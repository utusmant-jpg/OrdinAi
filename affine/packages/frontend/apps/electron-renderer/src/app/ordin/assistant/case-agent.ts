import type {
  AgentToolName,
  ModelMessage,
  ModelOptions,
  ModelReply,
  ModelResult,
  ModelToolCall,
} from '@affine/electron/ordin-models';

import { isUnconfirmedSpeech } from '../speech-lead';
import type { CaseCitation } from '../workspace-state';
import { isConversationalReply } from './conversational-reply';
import { needsResearch, recordText, unsupportedLaw } from './draft-law';

/** What one case tool found. Passages become citable sources. */
export type ToolOutcome = {
  passages?: CaseCitation[];
  /** Stop the work loop instead of letting it invent a legal answer in prose. */
  researchRequired?: true;
  note?: string;
  data?: Record<string, unknown>;
  /**
   * Text whose [#k] markers refer to passages[k - 1]; they are rewritten to
   * the passages' S references.
   */
  citedText?: { key: string; text: string };
  /** A larger result size, for a tool that reports on many files at once. */
  limit?: number;
};
export type AgentTool = {
  name: AgentToolName;
  /**
   * Run the tool on this device. `say` sets the plain-English progress line,
   * for example "Reading the incident report…".
   */
  run(
    args: Record<string, unknown>,
    say: (text: string) => void
  ): Promise<ToolOutcome>;
};

/**
 * Every passage the model may cite this turn, in S-reference order. The first
 * entries are the initial packet; tool results append to it, so citation
 * chips and quote verification keep working on the final answer.
 */
export class SourceLedger {
  readonly items: CaseCitation[];
  constructor(initial: CaseCitation[] = []) {
    this.items = [...initial];
  }
  /** Add a passage, or find the same one, and return its 1-based S number. */
  add(citation: CaseCitation) {
    const index = this.items.findIndex(
      item =>
        item.projectId === citation.projectId &&
        item.sourceId === citation.sourceId &&
        item.locator === citation.locator &&
        item.text === citation.text
    );
    if (index >= 0) return index + 1;
    this.items.push(citation);
    return this.items.length;
  }
}

const MAX_RESULT_LENGTH = 16000;
const transientFailure =
  /took too long|temporarily unavailable|could not reach|interrupted/i;
// Room for a broad question over a large matter. Later steps resend mostly
// what the provider has cached, so looking again costs little.
const MAX_CONVERSATION_LENGTH = 380000;
export const AGENT_MAX_STEPS = 8;
export const AGENT_TIME_BUDGET_MS = 180000;

function transcriptContent(text: string) {
  return text.replace(
    /^\s*(?:Local )?Machine transcript \((?:verify against original|test)\):\s*/i,
    ''
  );
}

/** The text sent back to the model for one tool call. */
export function toolResultContent(outcome: ToolOutcome, ledger: SourceLedger) {
  const limit = Math.max(MAX_RESULT_LENGTH, outcome.limit ?? 0);
  const initial = ledger.items.length;
  const passages = (outcome.passages ?? []).map(passage => ({
    ref: 'S' + ledger.add(passage),
    fileId: passage.sourceId,
    file: passage.sourceName,
    location: passage.locator,
    excerpt: isUnconfirmedSpeech(passage)
      ? transcriptContent(passage.text)
      : passage.text,
    ...(isUnconfirmedSpeech(passage) && { kind: 'machine-generated speech' }),
    ...((passage.readingState === 'uncertain' ||
      passage.readingState === 'conflict') && {
      readingWarning:
        'Attribute this reading to the source. Do not assert disputed details.',
    }),
  }));
  const cited = outcome.citedText;
  const metadata = {
    ...outcome.data,
    ...(cited
      ? {
          [cited.key]: cited.text.replace(
            /\[#(\d{1,3})\]/g,
            (_match, k: string) => {
              const passage = passages[Number(k) - 1];
              return passage ? '[' + passage.ref + ']' : '';
            }
          ),
        }
      : {}),
    ...(outcome.note ? { note: outcome.note } : {}),
  };
  // Never cut serialized JSON or leave an unseen passage citable. Bound the
  // number of serializations even for long, heavily escaped OCR or tool notes.
  const reduced = {
    note: 'Partial tool result. Search or read a narrower selection before claiming full coverage.',
  };
  const encode = (count: number, width: number, minimal = false) =>
    JSON.stringify({
      ...(minimal ? reduced : metadata),
      ...(outcome.passages
        ? {
            passages: passages
              .slice(0, count)
              .map(item =>
                item.excerpt.length > width
                  ? { ...item, excerpt: item.excerpt.slice(0, width) + '…' }
                  : item
              ),
          }
        : {}),
      ...(count < passages.length
        ? { omittedPassages: passages.length - count }
        : {}),
    });
  const full = encode(passages.length, Infinity);
  if (full.length <= limit) return full;
  // Drop a summary that would crowd out its supporting passages or reference
  // omitted rows. Never retain its instruction to cover every file.
  const minimal = encode(passages.length, 200).length > limit;
  let lo = 0,
    hi = passages.length;
  while (lo < hi) {
    const count = Math.ceil((hi + lo) / 2);
    if (encode(count, 200, minimal).length <= limit) lo = count;
    else hi = count - 1;
  }
  const count = lo;
  const last = passages
    .slice(0, count)
    .reduce((n, p) => Math.max(n, Number(p.ref.slice(1))), initial);
  ledger.items.length = last;
  if (!count) return encode(0, 0, minimal);
  lo = 200;
  hi = limit;
  while (lo < hi) {
    const width = Math.ceil((hi + lo) / 2);
    if (encode(count, width, minimal).length <= limit) lo = width;
    else hi = width - 1;
  }
  return encode(count, lo, minimal);
}

function conversationLength(messages: ModelMessage[]) {
  return messages.reduce(
    (total, message) =>
      total +
      message.content.length +
      ('toolCalls' in message && message.toolCalls
        ? JSON.stringify(message.toolCalls).length
        : 0),
    0
  );
}

// Saved answers show evidence markers as [E:1]; a model may echo that form.
const citesSource = /\[(?:S|E:)[1-9]\d{0,2}\b/;

/**
 * Answer a case question in several steps: the model may search, read and
 * look again at originals through the supplied tools before it answers. The
 * loop stops at the step limit or the time budget, when the request is
 * cancelled, or when the model answers.
 */
export async function runCaseAgent(args: {
  send: (
    messages: ModelMessage[],
    options: ModelOptions
  ) => Promise<ModelResult<ModelReply>>;
  messages: ModelMessage[];
  options: ModelOptions;
  tools: AgentTool[];
  ledger: SourceLedger;
  isActive: () => boolean;
  activity: (text: string) => void;
  maxSteps?: number;
  timeBudgetMs?: number;
  /** Tool calls allowed in all; past it the answer is written. */
  maxToolCalls?: number;
  now?: () => number;
  /**
   * Whether to ask once more for [S#] markers when the answer has none. Off
   * once a work product carries the citations.
   */
  citationNudge?: () => boolean;
  /** A single requested file is already written and checked. */
  draftComplete?: () => boolean;
}): Promise<
  | { result: ModelResult<ModelReply>; steps: number; toolCalls: number }
  | undefined
> {
  const now = args.now ?? Date.now;
  const started = now();
  const maxSteps = args.maxSteps ?? AGENT_MAX_STEPS;
  const budget = args.timeBudgetMs ?? AGENT_TIME_BUDGET_MS;
  const tools = new Map(args.tools.map(tool => [tool.name, tool]));
  const messages = [...args.messages];
  const agentTools = [...tools.keys()];
  let steps = 0;
  let toolCalls = 0;
  let nudged = false;
  // A long answer whose later step timed out or dropped is written once from
  // what was already found instead of failing the whole question.
  let recovering = false;
  const outOfTime = () => now() - started >= budget;
  for (;;) {
    const final =
      recovering ||
      !agentTools.length ||
      steps >= maxSteps ||
      toolCalls >= (args.maxToolCalls ?? Infinity) ||
      outOfTime() ||
      conversationLength(messages) > MAX_CONVERSATION_LENGTH;
    args.activity(
      final && steps > 0
        ? 'Writing the answer…'
        : args.options.workMode && !args.ledger.items.length
          ? 'Preparing the draft…'
          : steps > 0
            ? 'Going over what was found…'
            : 'Reading the matching passages…'
    );
    steps++;
    const result = await args.send(messages, {
      ...args.options,
      ...(agentTools.length
        ? { agentTools, ...(final ? { agentFinal: true } : {}) }
        : {}),
    });
    if (!args.isActive()) return;
    const calls: ModelToolCall[] =
      result.ok && !final ? (result.value.toolCalls ?? []) : [];
    if (
      !result.ok &&
      !recovering &&
      steps > 1 &&
      args.ledger.items.length &&
      transientFailure.test(result.error)
    ) {
      recovering = true;
      continue;
    }
    if (!result.ok || !calls.length) {
      if (
        result.ok &&
        args.options.workMode &&
        unsupportedLaw(recordText(result.value.text, args.ledger.items))
      )
        return {
          result: { ok: true, value: { text: needsResearch } },
          steps,
          toolCalls,
        };
      // The answer must cite. Ask once for the markers when the model
      // answered from case passages without any.
      if (
        result.ok &&
        !final &&
        !nudged &&
        (args.citationNudge?.() ?? true) &&
        args.ledger.items.length &&
        result.value.text.trim() &&
        !citesSource.test(result.value.text) &&
        !isConversationalReply(result.value.text)
      ) {
        nudged = true;
        messages.push(
          { role: 'assistant', content: result.value.text },
          {
            role: 'user',
            content:
              'Rewrite the answer above with a standalone [S#] marker after every factual statement about the case, using only S references from the packet or tool results. Keep everything else the same. If there are no factual claims, return the original answer unchanged. Never explain missing or unnecessary citations.',
          }
        );
        continue;
      }
      return { result, steps, toolCalls };
    }
    messages.push({
      role: 'assistant',
      content: result.value.text,
      toolCalls: calls,
    });
    for (const call of calls) {
      toolCalls++;
      const tool = tools.get(call.name);
      let outcome: ToolOutcome;
      if (!tool) outcome = { note: 'That tool is not available here.' };
      // Showing a file takes no time, so it still runs when research time
      // is over.
      else if (
        outOfTime() &&
        !['open_source', 'check_work', 'deliver_work'].includes(call.name)
      )
        outcome = {
          note: 'There is no time left to look further. Deliver any work product now with deliver_work, then answer from what you have.',
        };
      else {
        try {
          outcome = await tool.run(call.arguments, text => {
            if (args.isActive()) args.activity(text);
          });
        } catch {
          outcome = { note: 'That could not be read right now.' };
        }
      }
      if (!args.isActive()) return;
      if (
        outcome.researchRequired &&
        (!args.options.workMode ||
          ['visual', 'show', 'draw'].includes(call.name))
      ) {
        recovering = true;
        outcome = {
          note: 'The graphic was not delivered. Answer the factual question in text using the original evidence and exact citations. Omit unsupported law and do not claim to have created a graphic.',
        };
      } else if (outcome.researchRequired)
        return {
          result: { ok: true, value: { text: needsResearch } },
          steps,
          toolCalls,
        };
      if (args.draftComplete?.())
        return {
          result: {
            ok: true,
            value: { text: 'The draft is ready for review.' },
          },
          steps,
          toolCalls,
        };
      messages.push({
        role: 'tool',
        toolCallId: call.id,
        name: call.name,
        content: toolResultContent(outcome, args.ledger),
      });
    }
    // A drawing or a batch of document changes is long and already applied;
    // later steps resend only a short note of it, which keeps their cost down.
    const sent = messages.at(-(calls.length + 1));
    if (sent && sent.role === 'assistant' && sent.toolCalls)
      sent.toolCalls = sent.toolCalls.map(shortenAppliedCall);
  }
}

const LONG_ARGUMENT = 1500;
/** The arguments of an applied work call, with long HTML and batches summarized. */
export function shortenAppliedCall(call: ModelToolCall): ModelToolCall {
  if (call.signature || !['draw', 'draw_work', 'office'].includes(call.name))
    return call;
  const args = { ...call.arguments };
  let changed = false;
  if (typeof args.html === 'string' && args.html.length > LONG_ARGUMENT) {
    args.html =
      args.html.slice(0, 400) +
      ' … [' +
      args.html.length +
      ' characters, already drawn]';
    changed = true;
  }
  if (
    Array.isArray(args.operations) &&
    JSON.stringify(args.operations).length > LONG_ARGUMENT
  ) {
    const count = args.operations.length;
    args.operations = args.operations.slice(0, 2);
    args.applied = count + ' operations were applied; the first two are shown';
    changed = true;
  }
  return changed ? { ...call, arguments: args } : call;
}

/**
 * Persisted messages keep at most `limit` sources. When the agent gathered
 * more, keep the cited passages (and fill with the rest in order) and
 * renumber the answer's markers to match.
 */
export function compactCitedSources(
  text: string,
  sources: CaseCitation[],
  limit = 40,
  citedOnly = false,
  graphic?: ReadonlySet<CaseCitation>
) {
  if (!citedOnly && sources.length <= limit) return { text, sources };
  // Saved E: references and model S references address the same ledger.
  // Match complete groups only, so a malformed suffix cannot silently become
  // a citation. Research numbers inside a mixed group keep their own index.
  const group = /\[(?:[SR]|E:)[1-9]\d*(?:[ ,;\t]+(?:[SR]|E:)[1-9]\d*)*\]/g;
  const marker = /\b(S|E:)([1-9]\d*)\b/g;
  const cited = new Set<number>();
  for (const match of text.matchAll(group))
    for (const id of match[0].matchAll(marker)) {
      const index = Number(id[2]) - 1;
      if (index < sources.length) cited.add(index);
    }
  if (graphic?.size)
    sources.forEach((source, i) => {
      if (graphic.has(source)) cited.add(i);
    });
  if (citedOnly && cited.size) limit = Math.min(limit, cited.size);

  // If the answer cites more passages than fit, reserve a slot for each
  // cited file first. A long transcript cannot crowd out its counterpart.
  const keep = new Set<number>();
  const represented = new Set<string>();
  for (const index of cited) {
    if (keep.size >= limit) break;
    const file = sources[index].sourceId;
    if (!represented.has(file)) {
      represented.add(file);
      keep.add(index);
    }
  }
  for (const index of cited) {
    if (keep.size >= limit) break;
    keep.add(index);
  }
  for (let index = 0; keep.size < limit && index < sources.length; index++)
    keep.add(index);

  const ordered = [...keep].sort((a, b) => a - b);
  const renumber = new Map(ordered.map((old, index) => [old, index + 1]));
  const rewritten = text.replace(group, value =>
    value.replace(marker, (_whole, prefix: string, id: string) => {
      const target = renumber.get(Number(id) - 1);
      // An omitted or unknown reference must remain out of range for the
      // evidence checker, never disappear or point to a different source.
      return prefix + (target ?? ordered.length + 1);
    })
  );
  return { text: rewritten, sources: ordered.map(index => sources[index]) };
}
