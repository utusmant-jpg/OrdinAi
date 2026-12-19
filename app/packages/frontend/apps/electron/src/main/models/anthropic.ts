import Anthropic from '@anthropic-ai/sdk';

import {
  type ProviderId,
  providerName,
  supportsClaudeEffort,
} from '../../shared/ordin-models';
import { ModelError, type Transport } from './model-error';
import { providerLimit } from './provider-limit';

/**
 * Claude through Anthropic's own API. The rest of Ordin speaks the OpenAI
 * Chat Completions shape, so this module accepts that request body, sends it
 * with Anthropic's SDK over Ordin's metered network function, and answers in
 * the same shape. Thinking blocks Claude returns with tool calls travel back
 * with those calls, so a case answer that looks again keeps its reasoning.
 */
const provider: ProviderId = 'anthropic';
const name = providerName(provider);

type ChatPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };
type ChatMessage = {
  role: string;
  content?: string | ChatPart[] | null;
  tool_calls?: {
    id: string;
    function: { name: string; arguments: string };
    /** Claude's thinking for this turn, carried on its first call. */
    thinking?: unknown[];
  }[];
  tool_call_id?: string;
};
type ChatTool = {
  type?: string;
  function?: { name: string; description?: string; parameters?: object };
};
export type ChatBody = {
  model: string;
  messages: ChatMessage[];
  max_tokens?: number;
  max_completion_tokens?: number;
  response_format?: { type: string };
  tools?: ChatTool[];
  tool_choice?: 'none' | 'auto' | 'required';
  parallel_tool_calls?: boolean;
  reasoning_effort?: 'low' | 'medium' | 'high';
  /**
   * Ordin's own flag, never sent: the conversation will be sent again with
   * more turns (a case answer that looks again), so cache it.
   */
  cache_conversation?: boolean;
  [field: string]: unknown;
};

/** A thinking block list small enough to carry on a tool call, or nothing. */
export function thinkingSignature(blocks: unknown[]) {
  if (!blocks.length) return undefined;
  const text = 'anthropic:' + JSON.stringify(blocks);
  return text.length <= 200000 ? text : undefined;
}
export function thinkingFromSignature(signature: unknown): unknown[] {
  if (typeof signature !== 'string' || !signature.startsWith('anthropic:'))
    return [];
  try {
    const blocks = JSON.parse(signature.slice('anthropic:'.length));
    return Array.isArray(blocks)
      ? blocks.filter(
          block =>
            block &&
            typeof block === 'object' &&
            (block.type === 'thinking' || block.type === 'redacted_thinking')
        )
      : [];
  } catch {
    return [];
  }
}

function imageBlock(url: string) {
  const match = /^data:(image\/(?:jpeg|png|gif|webp));base64,(.+)$/s.exec(url);
  if (match)
    return {
      type: 'image' as const,
      source: {
        type: 'base64' as const,
        media_type: match[1] as 'image/jpeg' | 'image/png',
        data: match[2],
      },
    };
  if (url.startsWith('https://'))
    return { type: 'image' as const, source: { type: 'url' as const, url } };
  return undefined;
}
function userContent(content: ChatMessage['content']) {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  const blocks: object[] = [];
  for (const part of content ?? []) {
    if (part.type === 'text' && part.text) blocks.push(part);
    if (part.type === 'image_url') {
      const image = imageBlock(part.image_url.url);
      if (image) blocks.push(image);
    }
  }
  return blocks;
}
function text(content: ChatMessage['content']) {
  if (typeof content === 'string') return content;
  return (content ?? [])
    .map(part => (part.type === 'text' ? part.text : ''))
    .join('');
}

/** The Chat Completions body as a Messages API request. */
export function anthropicRequest(body: ChatBody, keepThinking = true) {
  const system: string[] = [];
  const messages: { role: 'user' | 'assistant'; content: object[] }[] = [];
  const push = (role: 'user' | 'assistant', blocks: object[]) => {
    if (!blocks.length) return;
    const last = messages.at(-1);
    // Claude takes alternating turns; tool results join one user turn.
    if (last?.role === role) last.content.push(...blocks);
    else messages.push({ role, content: blocks });
  };
  for (const message of body.messages) {
    if (message.role === 'system' || message.role === 'developer') {
      const value = text(message.content);
      if (value.trim()) system.push(value);
    } else if (message.role === 'tool')
      push('user', [
        {
          type: 'tool_result',
          tool_use_id: message.tool_call_id,
          content: text(message.content) || '(empty)',
        },
      ]);
    else if (message.role === 'assistant') {
      const calls = message.tool_calls ?? [];
      const thinking = keepThinking
        ? calls.flatMap(call => call.thinking ?? [])
        : [];
      const value = text(message.content);
      push('assistant', [
        ...(thinking as object[]),
        ...(value.trim() ? [{ type: 'text', text: value }] : []),
        ...calls.map(call => {
          let input: unknown = {};
          try {
            input = JSON.parse(call.function.arguments || '{}');
          } catch {}
          return {
            type: 'tool_use',
            id: call.id,
            name: call.function.name,
            input: input && typeof input === 'object' ? input : {},
          };
        }),
      ]);
    } else push('user', userContent(message.content));
  }
  const json = body.response_format?.type === 'json_object';
  if (json)
    system.push(
      'Reply with one JSON object only: no code fence and no other text.'
    );
  const tools = (body.tools ?? [])
    .map(tool => tool.function)
    .filter(fn => !!fn)
    .map(fn => ({
      name: fn.name,
      ...(fn.description ? { description: fn.description } : {}),
      input_schema: (fn.parameters ?? { type: 'object', properties: {} }) as {
        type: 'object';
      },
    }));
  // Claude's newest models refuse a forced tool choice; ask in words instead.
  if (tools.length && body.tool_choice === 'required')
    system.push('Answer by calling exactly one of the supplied tools.');
  // A case answer sends the same packet again at every step; a cache
  // breakpoint after the newest turn lets the next step read it back at a
  // tenth of the price instead of paying for it again.
  const last = messages.at(-1);
  if (body.cache_conversation && last?.content.length)
    last.content[last.content.length - 1] = {
      ...last.content[last.content.length - 1],
      cache_control: { type: 'ephemeral' },
    };
  const limit = Number(body.max_completion_tokens ?? body.max_tokens);
  return {
    model: body.model,
    // Without streaming the SDK refuses limits it expects to run past ten
    // minutes; 16,000 tokens covers the longest answer Ordin asks for.
    max_tokens:
      Number.isFinite(limit) && limit > 0
        ? Math.min(Math.round(limit), 16000)
        : 16000,
    ...(system.length ? { system: system.join('\n\n') } : {}),
    messages,
    ...(tools.length
      ? {
          tools,
          tool_choice:
            body.tool_choice === 'none'
              ? { type: 'none' as const }
              : {
                  type: 'auto' as const,
                  ...(body.parallel_tool_calls === false
                    ? { disable_parallel_tool_use: true }
                    : {}),
                },
        }
      : {}),
    ...(body.reasoning_effort && supportsClaudeEffort(body.model)
      ? { output_config: { effort: body.reasoning_effort } }
      : {}),
  };
}

/** Strips a code fence around a JSON reply. */
function jsonText(value: string) {
  const trimmed = value.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(trimmed);
  if (fenced) return fenced[1];
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  return start > 0 && end > start ? trimmed.slice(start, end + 1) : trimmed;
}

export const refusalText =
  'Claude declined to answer this request. Try rephrasing it, or choose another model in Settings › Models.';

/** A Messages API reply in the Chat Completions response shape. */
export function chatResponse(reply: Record<string, any>, json = false) {
  const thinking: unknown[] = [];
  const calls: object[] = [];
  let content = '';
  for (const block of Array.isArray(reply.content) ? reply.content : []) {
    if (block?.type === 'text' && typeof block.text === 'string')
      content += block.text;
    if (block?.type === 'thinking' || block?.type === 'redacted_thinking')
      thinking.push(block);
    if (block?.type === 'tool_use')
      calls.push({
        id: block.id,
        type: 'function',
        function: {
          name: block.name,
          arguments: JSON.stringify(block.input ?? {}),
        },
      });
  }
  const refused = reply.stop_reason === 'refusal';
  const signature = calls.length ? thinkingSignature(thinking) : undefined;
  return {
    model: reply.model,
    choices: [
      {
        finish_reason: reply.stop_reason,
        message: {
          role: 'assistant',
          content: content ? (json ? jsonText(content) : content) : null,
          ...(refused && !content ? { refusal: refusalText } : {}),
          ...(calls.length ? { tool_calls: calls } : {}),
          ...(signature ? { signature } : {}),
        },
      },
    ],
  };
}

function client(key: string, transport: Transport, seen: { error?: unknown }) {
  return new Anthropic({
    apiKey: key,
    // Ordin's network function follows the firm's proxy, counts the cost and
    // stops at a matter's limit; remember its own errors to report them.
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        return await transport(input, init);
      } catch (error) {
        seen.error = error;
        throw error;
      }
    }) as typeof fetch,
    // Ordin retries provider limits itself and shows each failure plainly.
    maxRetries: 0,
    timeout: 300000,
  });
}

async function failure(
  error: unknown,
  seen: { error?: unknown },
  signal: AbortSignal,
  model?: string
) {
  if (seen.error instanceof ModelError) return seen.error;
  if (error instanceof ModelError) return error;
  if (error instanceof Anthropic.APIError && typeof error.status === 'number') {
    const status = error.status;
    const detail = JSON.stringify(error.error ?? {});
    if (status === 401 || status === 403)
      return new ModelError(
        name +
          ' rejected this key or its permissions. Check the key and its access.'
      );
    if (status === 429)
      return providerLimit(
        provider,
        new Response(detail, {
          status: 429,
          headers: error.headers ?? undefined,
        }),
        model
      );
    // Anthropic answers 400 when the account has no credit left.
    if (status === 400 && /credit balance|billing/i.test(detail))
      return providerLimit(
        provider,
        new Response(
          JSON.stringify({ error: { type: 'billing', message: 'credit' } }),
          { status: 429 }
        ),
        model
      );
    if (status === 404)
      return new ModelError(
        'The model is unavailable. Refresh the model list and choose another model.'
      );
    if (status >= 500)
      return new ModelError(
        name + ' is temporarily unavailable. Try again later.'
      );
    return new ModelError(
      name +
        ' could not accept the request. Check your model and message length.'
    );
  }
  if (signal.aborted || error instanceof Anthropic.APIConnectionTimeoutError)
    return new ModelError(name + ' took too long to respond. Try again.');
  return new ModelError(
    'Could not reach ' +
      name +
      ' or read its response. Check your connection and try again.'
  );
}

/**
 * Sends a Chat Completions body to Claude and returns the reply in that
 * shape. Throws ModelError, or ProviderLimitError for credit and rate limits.
 */
export async function anthropicChat(
  body: ChatBody,
  key: string,
  transport: Transport,
  signal: AbortSignal,
  keepThinking = true
) {
  const seen: { error?: unknown } = {};
  try {
    const reply = await client(key, transport, seen).messages.create(
      anthropicRequest(
        body,
        keepThinking
      ) as Anthropic.MessageCreateParamsNonStreaming,
      { signal }
    );
    return chatResponse(
      reply as unknown as Record<string, any>,
      body.response_format?.type === 'json_object'
    );
  } catch (error) {
    throw await failure(error, seen, signal, body.model);
  }
}

/** The Claude models this key can use. Every current Claude model reads images. */
export async function anthropicModels(key: string, transport: Transport) {
  const seen: { error?: unknown } = {};
  const signal = AbortSignal.timeout(20000);
  const ids: string[] = [];
  try {
    for await (const model of client(key, transport, seen).models.list(
      { limit: 1000 },
      { signal }
    )) {
      if (/^claude-[a-z0-9.-]{1,120}$/.test(model.id)) ids.push(model.id);
      if (ids.length >= 500) break;
    }
  } catch (error) {
    throw await failure(error, seen, signal);
  }
  return ids;
}
