import type { ResearchSource } from '@affine/electron/ordin-research';
import {
  isStandaloneWorkId,
  type OfficeOperation,
  standaloneWorkId,
  type WorkCitation,
} from '@affine/electron/ordin-work';

import {
  type ResearchClaim,
  trustedPinpoint,
  validateResearchClaim,
} from '../research/synthesis';
import type { WorkProductRef } from '../workspace-state';
import {
  claimsResearch,
  researchDraftTitle,
  unsupportedLaw,
} from './draft-law';
import { wantsWork } from './work-intent';
import { GENERAL_WORK_ID, workProductRef } from './work-tools';

export function isLegalDraftRequest(prompt: string, recentResearch = false) {
  const text = prompt
    .replace(/\s+/g, ' ')
    // A factual brief about an existing order can name the exhibit
    // without asking for a new suppression argument.
    .replace(/\b(?:order on suppression|suppression order)\.pdf\b/gi, 'exhibit')
    .replace(
      /\b(?:do not|don['’]t) research(?: or (?:provide|offer|give) legal advice)?\b/gi,
      ''
    )
    .replace(
      /\b(?:no|without|skip|exclude|omit|do not include) (?:any )?(?:legal (?:analysis|research|advice|argument)|case law)\b/gi,
      ''
    )
    .replace(
      /\bbrief (?=summary|overview|outline|report|timeline|memo|letter|description|explanation|chronology|statement|update|note)/gi,
      ''
    )
    .trim();
  if (
    /\b(?:do not|don't|don’t|never) (?:draft|write|make|prepare|create|export)\b/i.test(
      text
    )
  )
    return false;
  if (
    /^(?:did|does|do|was|were|is|are|has|have|had|who|when|where|why|which|whose)\b/i.test(
      text
    ) &&
    !/\byou\b/i.test(text)
  )
    return false;
  const writing =
    wantsWork(text, recentResearch) ||
    /\b(?:draft|prepare|write|redraft|revise|compose|turn .{1,36} into|convert|export|save)\b.{0,100}\b(?:argument|analysis|memorandum|memo|opposition|motion|brief|pleading|document|Word|docx|legal opinion)\b/i.test(
      text
    );
  if (!writing) return false;
  if (
    !/\b(?:memo(?:randum)?|brief|motion|pleading|response|opposition|letter|argument|analysis|legal opinion|word|docx?|document|petition|pdf)\b/i.test(
      text
    )
  )
    return false;
  return (
    recentResearch ||
    unsupportedLaw(text) ||
    /\b(?:motion|brief|pleading|petition|opposition|case law|legal|controlling|law|research|case citations?|precedent|rulings?|statut(?:e|ory)|authorit(?:y|ies)|[a-z]+ amendment|admissibility|suppress(?:ion)?|probable cause|reasonable suspicion|jurisdiction|constitution(?:al)?|summary judgment|limitations period|Miranda|habeas|appeal|injunction)\b/i.test(
      text
    )
  );
}

type DraftInput = {
  projectId?: string;
  threadId: string;
  standalone?: boolean;
  question: string;
  /** Only independently admitted claims from the live research run qualify.
   * Never accept the answer itself, source snippets, or prior chat text. */
  result: {
    sources: ResearchSource[];
    claims?: ResearchClaim[];
    notice?: string;
  };
  signal: AbortSignal;
  marginInches?: number;
};

const clean = (value: string) => value.replace(/\s+/g, ' ').trim();
const marker = /\[\s*[SR]\d/i;
const userText = (text: string) =>
  clean(text).replace(/\[\s*([SR]\d[^\]]*)\]/gi, '($1)');

function paragraph(
  text: string,
  style = 'Normal',
  size = '12pt'
): OfficeOperation {
  return {
    command: 'add',
    parent: '/body',
    type: 'paragraph',
    props: { text, style, font: 'Times New Roman', size, spaceAfter: '7pt' },
  };
}

function draftContents(input: DraftInput, standalone: boolean) {
  const { result, question } = input;
  if (!result.claims?.length || result.claims.length > 24) return;
  const margin = input.marginInches ?? 1;
  const marginValue = margin + 'in';
  const operations: OfficeOperation[] = [
    {
      command: 'set',
      path: '/section[1]',
      props: {
        marginTop: marginValue,
        marginRight: marginValue,
        marginBottom: marginValue,
        marginLeft: marginValue,
      },
    },
    paragraph(researchDraftTitle, 'Title', '19pt'),
    paragraph(
      'Prepared ' +
        new Date().toISOString().slice(0, 10) +
        ' · For attorney review',
      'Normal',
      '10pt'
    ),
    paragraph('Research question', 'Heading1', '14pt'),
    paragraph(userText(question)),
    paragraph('Brief answer', 'Heading1', '14pt'),
  ];
  const passages: OfficeOperation[] = [];
  const citations: WorkCitation[] = [];
  const references = new Map<number, { label: string; url: string }>();
  for (const raw of result.claims) {
    const approved = validateResearchClaim(raw, result.sources);
    if (!approved) return;
    const { ref, text, quote } = approved;
    const source = result.sources[ref - 1];
    if (
      !URL.canParse(source.url) ||
      !/^https?:\/\//i.test(source.url) ||
      claimsResearch(clean(text)) ||
      marker.test(
        [source.title, source.url, source.citation, text, quote].join(' ')
      )
    )
      return;
    const url = new URL(source.url);
    if (url.username || url.password) return;
    const sourceTitle = clean(source.title);
    const label = 'Source ' + ref;
    const citation =
      source.citation && !sourceTitle.includes(source.citation)
        ? sourceTitle + ', ' + source.citation
        : sourceTitle;
    references.set(ref, { label: label + ' · ' + citation, url: source.url });
    // The office engine accepts no case ledger in a standalone chat.
    // In either mode include actual public URLs and exact supporting words.
    const locator = trustedPinpoint(quote, source);
    const suffix = locator ? label + ', ' + locator : label;
    const citationRef = citations.length + 1;
    if (!standalone)
      citations.push({
        ref: citationRef,
        fileId: 'public-research-' + ref,
        file: citation,
        locator: suffix,
        text: clean(quote),
      });
    if (passages.length === 1)
      operations.push(paragraph('Analysis', 'Heading1', '14pt'));
    operations.push(
      paragraph(
        clean(text) +
          (standalone ? ' (' + suffix + ')' : ' [S' + citationRef + ']')
      )
    );
    passages.push(
      paragraph(suffix + ' — “' + clean(quote) + '”', 'Quote', '11pt')
    );
  }
  operations.push(
    paragraph('Scope and limitations', 'Heading1', '14pt'),
    paragraph(
      'This draft is limited to the linked sources. Confirm applicability, later treatment and the law in force on the relevant date before relying on it.'
    )
  );
  if (result.notice) {
    operations.push(paragraph(userText(result.notice)));
  }
  operations.push(
    paragraph('Supporting passages', 'Heading1', '14pt'),
    ...passages,
    paragraph('Sources', 'Heading1', '14pt')
  );
  for (const { label, url } of references.values()) {
    operations.push(paragraph(label), paragraph(url, 'Normal', '10pt'));
  }
  return { operations, citations };
}

const notCreated =
  'The Word draft could not be checked. The research remains available in this chat.';

/** Assemble plain Word paragraphs from the reviewed claims. Never ask a
 * second drafting model to invent pinpoints, new conclusions or quotations. */
export async function createResearchDraft(input: DraftInput): Promise<{
  work?: WorkProductRef;
  notice: string;
}> {
  const bridge = window.ordinWork;
  if (!bridge || input.signal.aborted) return { notice: notCreated };
  let projectId = input.projectId ?? GENERAL_WORK_ID;
  let workId: string | undefined;
  let completed = false;
  try {
    if (!input.projectId && input.standalone)
      projectId = standaloneWorkId(input.threadId);
    const contents = draftContents(input, isStandaloneWorkId(projectId));
    if (!contents)
      return {
        notice:
          'I couldn’t confirm enough supporting passages to create a Word draft.',
      };
    const made = await bridge.create(projectId, 'docx', researchDraftTitle);
    if (!made.ok || made.value.projectId !== projectId || made.value.delivered)
      return { notice: notCreated };
    workId = made.value.id;
    if (input.signal.aborted) return { notice: notCreated };
    const applied = await bridge.office({
      projectId,
      workId,
      operations: contents.operations,
    });
    if (!applied.ok || !applied.value.ok || input.signal.aborted)
      return { notice: notCreated };
    const check = await bridge.inspect(projectId, workId);
    if (!check.ok || check.value.issues.length || input.signal.aborted)
      return { notice: notCreated };
    // The engine prefixes each line with its paragraph path. Compare the
    // entire body to reject added prose, dropped qualifiers and reordering.
    const readback = check.value.text.replace(
      /^\[\/body\/p\[[^\]]+\]\] /gm,
      ''
    );
    const expected = contents.operations
      .filter(op => op.type === 'paragraph')
      .map(op => (op.props as { text: string }).text)
      .join(' ');
    if (clean(readback) !== clean(expected)) return { notice: notCreated };
    const delivery = await bridge.deliver(
      projectId,
      workId,
      contents.citations,
      {
        quoteMismatches: [],
        issues: [],
      }
    );
    if (
      !delivery.ok ||
      !delivery.value.delivered ||
      delivery.value.id !== workId ||
      delivery.value.projectId !== projectId ||
      delivery.value.check?.citations !== contents.citations.length ||
      delivery.value.check.unconfirmed ||
      delivery.value.check.issues.length ||
      input.signal.aborted
    )
      return { notice: notCreated };
    completed = true;
    return {
      work: workProductRef(delivery.value),
      notice:
        'The editable research memo includes supporting passages and source links for review.',
    };
  } catch {
    return { notice: notCreated };
  } finally {
    if (workId && !completed)
      await bridge.remove(projectId, workId).catch(() => {});
  }
}
