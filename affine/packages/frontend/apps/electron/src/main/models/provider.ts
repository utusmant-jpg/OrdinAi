import {
  AGENT_TOOL_NAMES,
  agentToolList,
  type ClaudeEffort,
  isGatewayProvider,
  type ModelMessage,
  type ModelOptions,
  type ModelReply,
  type ModelSelection,
  type ModelToolCall,
  outgoingModelMessages,
  type ProviderId,
  providerName,
  PROVIDERS,
} from '../../shared/ordin-models';
import { compatibleSpeech } from '../evidence/catalog';
import { providerLimit, ProviderLimitError } from './provider-limit';
export { providerLimit, ProviderLimitError };
export { providerLimitMessage, retryDelay } from './provider-limit';
import {
  anthropicChat,
  anthropicModels,
  thinkingFromSignature,
} from './anthropic';
import {
  agentDeclarationFor,
  agentToolCall,
  caseAction,
  declarations,
  inspectDeclaration,
} from './case-tools';
import { planResponse } from './chatgpt';
import {
  discoverGatewayModels,
  gatewayLists,
  gatewayOptions,
  noZdrRoute,
} from './gateway';
import {
  ModelError,
  requireCompleteReply,
  type Transport,
} from './model-error';

export { ModelError, type Transport };
/** OpenAI asked for this request on the Responses API instead. */
class ResponsesApiRequired extends ModelError {
  constructor() {
    super(
      'The provider could not accept the request. Check your model and message length.'
    );
  }
}
/**
 * How long one model reply may take. A long case answer with a large packet
 * can take several minutes on a reasoning model.
 */
const REPLY_TIMEOUT_MS = 300_000;
// OpenAI's GPT-6 models accept function tools only on the Responses API.
// Models found to need it at run time are remembered for this session.
const responsesModels = new Set<string>();
function usesResponsesApi(model: string) {
  return (
    responsesModels.has(model) || /^gpt-(?:[6-9]|\d{2,})(?:[.-]|$)/.test(model)
  );
}

// A rejected account or unavailable route needs a different assignment or key.
// Preserve completed observations and leave affected work pending.
export class ModelAccessError extends ModelError {}
export function requiresModelSetup(
  error: unknown
): error is ProviderLimitError | ModelAccessError {
  return (
    error instanceof ModelAccessError ||
    (error instanceof ProviderLimitError && error.quota)
  );
}

export function openAiApiUrl(endpoint: string) {
  const override = process.env.ORDIN_TEST_OPENAI_LOOPBACK_URL;
  if (!override) return 'https://api.openai.com/v1/' + endpoint;
  let base: URL;
  try {
    base = new URL(override);
  } catch {
    throw new ModelError('The loopback test provider URL is invalid.');
  }
  if (
    base.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)
  )
    throw new ModelError(
      'The loopback test provider must use http on a loopback address.'
    );
  return new URL(
    'v1/' + endpoint,
    base.href.endsWith('/') ? base.href : base.href + '/'
  ).href;
}

/** An endpoint of an OpenAI-format provider's API. */
export function providerApiUrl(provider: ProviderId, endpoint: string) {
  if (provider === 'openai') return openAiApiUrl(endpoint);
  const base = PROVIDERS[provider].base;
  if (!base) throw new ModelError('This provider does not use that API.');
  return base + endpoint;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};
}
function entries(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
export function validModelId(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    // OpenRouter and Groq name models "vendor/model".
    /^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,199}$/.test(id) &&
    !id.includes('..') &&
    !id.includes('//')
  );
}
function openAiTextModel(id: string) {
  // OpenAI's list endpoint returns IDs without modality or endpoint metadata.
  const base = id.startsWith('ft:') ? id.split(':')[1] : id;
  return (
    /^(gpt-(?:3\.5-turbo|[4-9]\d*|[1-9]\d+)|chatgpt-\d+|o[1-9]\d*(?:-|$))/.test(
      base
    ) &&
    !/(audio|realtime|transcri|tts|image|instruct|research|codex|computer|search|-pro(?:-|$)|embedding|diarize)/.test(
      base
    )
  );
}
function geminiTextModel(model: Record<string, unknown>, id: string) {
  return (
    /^(gemini-|gemma-)/.test(id) &&
    !/(image|tts|audio|live|robotics|embedding|computer-use|transcribe|lyria|deep-research|antigravity|nano-banana)/.test(
      id
    ) &&
    entries(model.supportedGenerationMethods).includes('generateContent')
  );
}

async function jsonRequest(
  transport: Transport,
  url: string,
  provider: ProviderId,
  key: string,
  signal: AbortSignal,
  body?: object
) {
  const headers: Record<string, string> =
    provider === 'gemini'
      ? { 'x-goog-api-key': key }
      : { Authorization: 'Bearer ' + key };
  if (body) headers['Content-Type'] = 'application/json';
  const name = providerName(provider);
  try {
    const response = await transport(url, {
      method: body ? 'POST' : 'GET',
      headers,
      signal,
      redirect: 'error',
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) {
      let invalidKey = response.status === 401 || response.status === 403;
      if (provider === 'gemini' && response.status === 400) {
        const body = record(await response.json().catch(() => null));
        invalidKey = entries(record(body.error).details).some(
          detail => record(detail).reason === 'API_KEY_INVALID'
        );
      }
      if (invalidKey)
        throw new ModelError(
          name +
            ' rejected this key or its permissions. Check the key and its access.'
        );
      if (response.status === 429 || response.status === 402)
        throw await providerLimit(
          provider,
          response,
          typeof (body as { model?: unknown } | undefined)?.model === 'string'
            ? (body as { model: string }).model
            : undefined
        );
      if (response.status === 404)
        throw new ModelError(
          'The model is unavailable. Refresh the model list and choose another model.'
        );
      if (isGatewayProvider(provider) && response.status === 400) {
        const refused = await noZdrRoute(response);
        if (refused) throw refused;
      }
      if (provider === 'openai' && response.status === 400) {
        const body = record(await response.json().catch(() => null));
        const message = record(body.error).message;
        if (typeof message === 'string' && message.includes('/v1/responses'))
          throw new ResponsesApiRequired();
      }
      if (response.status >= 500)
        throw new ModelError(
          name + ' is temporarily unavailable. Try again later.'
        );
      throw new ModelError(
        name +
          ' could not accept the request. Check your model and message length.'
      );
    }
    return record(await response.json());
  } catch (error) {
    if (error instanceof ModelError) throw error;
    if (signal.aborted)
      throw new ModelError(name + ' took too long to respond. Try again.');
    throw new ModelError(
      'Could not reach ' +
        name +
        ' or read its response. Check your connection and try again.'
    );
  }
}

/**
 * What an OpenAI-format provider's model does, from the fields its model list
 * gives (OpenRouter's input modalities, Mistral's capabilities) or, failing
 * those, its name.
 */
/**
 * An OpenRouter speech model that returns timed segments, so a quote cites
 * the second it was said. Others return text only and are left out.
 */
export function openRouterTimedSpeech(model: Record<string, unknown>) {
  return entries(model.output_modalities).some(item => {
    const modality = record(item);
    const supported = record(modality.supported_parameters);
    const timing = record(record(supported.timestamp_granularities).items);
    return (
      modality.type === 'transcription' &&
      entries(record(supported.response_format).values).includes(
        'verbose_json'
      ) &&
      entries(timing.values).includes('segment')
    );
  });
}
export function compatibleModelKind(
  model: Record<string, unknown>,
  id: string
): 'text' | 'vision' | 'transcription' | 'other' {
  if (compatibleSpeech.test(id)) return 'transcription';
  if (
    /embed|tts|speech|moderation|guard|rerank|image-gen|dall-e|ocr|audio|realtime|distil/i.test(
      id
    )
  )
    return 'other';
  const modalities = entries(record(model.architecture).input_modalities);
  const capabilities = record(model.capabilities);
  if (modalities.length)
    return modalities.includes('image') ? 'vision' : 'text';
  if (capabilities.vision === true) return 'vision';
  if (capabilities.completion_chat === false) return 'other';
  return /vision|-vl\b|vl-|pixtral|llama-4|gemma-3|mistral-(?:small|medium)|scout|maverick/i.test(
    id
  )
    ? 'vision'
    : 'text';
}

export async function discoverModels(
  provider: ProviderId,
  key: string,
  transport: Transport,
  onOpenAiCatalog?: (ids: string[]) => void
): Promise<string[]> {
  const ids = new Set<string>();
  const signal = AbortSignal.timeout(20000);
  if (provider === 'anthropic') {
    const catalog = await anthropicModels(key, transport);
    for (const id of catalog) ids.add(id);
    onOpenAiCatalog?.(catalog);
  } else if (isGatewayProvider(provider)) {
    const lists = gatewayLists(
      await discoverGatewayModels(transport, key),
      provider === 'vercel-zdr'
        ? 'zdr'
        : provider === 'vercel-pass'
          ? 'pass'
          : false
    );
    for (const id of lists.models) ids.add(id);
    onOpenAiCatalog?.(lists.mediaModels);
  } else if (provider !== 'openai' && provider !== 'gemini') {
    // OpenRouter lists its models to anyone, so the key is checked on its own
    // first; its speech models have a list of their own.
    if (provider === 'openrouter')
      await jsonRequest(
        transport,
        providerApiUrl(provider, 'key'),
        provider,
        key,
        signal
      );
    const data = await jsonRequest(
      transport,
      providerApiUrl(provider, 'models'),
      provider,
      key,
      signal
    );
    const media: string[] = [];
    for (const item of entries(data.data)) {
      const model = record(item);
      const id = model.id;
      if (!validModelId(id)) continue;
      const kind = compatibleModelKind(model, id);
      if (kind === 'text' || kind === 'vision') ids.add(id);
      // OpenRouter's speech models come from its own speech list below.
      if (
        kind === 'vision' ||
        (kind === 'transcription' && provider !== 'openrouter')
      )
        media.push(id);
    }
    if (provider === 'openrouter') {
      const speech = await jsonRequest(
        transport,
        providerApiUrl(provider, 'audio/transcriptions/models'),
        provider,
        key,
        signal
      ).catch(() => ({ data: [] }));
      for (const item of entries(record(speech).data)) {
        const id = record(item).id;
        if (validModelId(id) && openRouterTimedSpeech(record(item)))
          media.push(id);
      }
    }
    onOpenAiCatalog?.([...new Set(media)]);
  } else if (provider === 'openai') {
    const data = await jsonRequest(
      transport,
      openAiApiUrl('models'),
      provider,
      key,
      signal
    );
    const catalog = entries(data.data)
      .map(item => record(item).id)
      .filter(validModelId);
    for (const id of catalog) {
      if (openAiTextModel(id)) ids.add(id);
    }
    onOpenAiCatalog?.(catalog);
  } else {
    let token = '';
    const seen = new Set<string>();
    const allCatalog: string[] = [];
    do {
      const url = new URL(
        'https://generativelanguage.googleapis.com/v1beta/models'
      );
      url.searchParams.set('pageSize', '1000');
      if (token) url.searchParams.set('pageToken', token);
      const data = await jsonRequest(
        transport,
        url.href,
        provider,
        key,
        signal
      );
      const catalog: string[] = [];
      for (const item of entries(data.models)) {
        const model = record(item);
        const id =
          typeof model.name === 'string' && model.name.startsWith('models/')
            ? model.name.slice(7)
            : '';
        if (!validModelId(id)) continue;
        if (
          entries(model.supportedGenerationMethods).includes('generateContent')
        )
          catalog.push(id);
        if (geminiTextModel(model, id)) ids.add(id);
      }
      allCatalog.push(...catalog);
      token = typeof data.nextPageToken === 'string' ? data.nextPageToken : '';
      if (token && (seen.has(token) || seen.size >= 30))
        throw new ModelError(
          'Could not read the complete model list. Try again.'
        );
      seen.add(token);
    } while (token);
    onOpenAiCatalog?.(allCatalog);
  }
  if (!ids.size)
    throw new ModelError(
      'This key has no compatible text models. Check the provider account and model access.'
    );
  return [...ids].sort();
}

export function normalizeMessages(input: unknown): ModelMessage[] {
  if (!Array.isArray(input) || !input.length || input.length > 1200)
    throw new ModelError('Send a message in a shorter conversation.');
  let length = 0;
  let pendingCalls = new Set<string>();
  const messages = input.map((item: unknown): ModelMessage => {
    const { role, content, toolCalls, toolCallId, name } = record(item);
    if (role === 'tool') {
      const tool = AGENT_TOOL_NAMES.find(value => value === name);
      if (
        typeof toolCallId !== 'string' ||
        !pendingCalls.has(toolCallId) ||
        !tool ||
        typeof content !== 'string' ||
        !content.trim()
      )
        throw new ModelError('Enter a message before sending.');
      pendingCalls.delete(toolCallId);
      length += content.length;
      return { role, content, toolCallId, name: tool };
    }
    pendingCalls = new Set();
    if (
      (role !== 'user' && role !== 'assistant') ||
      typeof content !== 'string'
    )
      throw new ModelError('Enter a message before sending.');
    if (role === 'assistant' && toolCalls !== undefined) {
      const calls = entries(toolCalls).map(call => {
        const value = record(call);
        const parsed = agentToolCall(
          AGENT_TOOL_NAMES,
          value.id,
          value.name,
          value.arguments,
          value.signature
        );
        if (!parsed || parsed.id !== value.id)
          throw new ModelError('Enter a message before sending.');
        return parsed;
      });
      if (!calls.length || calls.length > 8)
        throw new ModelError('Enter a message before sending.');
      pendingCalls = new Set(calls.map(call => call.id));
      length += content.length;
      return { role, content, toolCalls: calls };
    }
    if (!content.trim())
      throw new ModelError('Enter a message before sending.');
    length += content.length;
    return { role, content };
  });
  if (length > 500000)
    throw new ModelError(
      'This conversation is too long. Start a new conversation and try again.'
    );
  const last = messages.at(-1)?.role;
  if (last !== 'user' && last !== 'tool')
    throw new ModelError('Enter a new message before sending.');
  return messages;
}

type Outgoing = ReturnType<typeof outgoingModelMessages>[number];
function openAiMessage(message: Outgoing) {
  if (message.role === 'tool')
    return {
      role: 'tool',
      tool_call_id: message.toolCallId,
      content: message.content,
    };
  if (message.role === 'assistant' && message.toolCalls?.length)
    return {
      role: 'assistant',
      content: message.content || null,
      tool_calls: message.toolCalls.map(call => ({
        id: call.id,
        type: 'function',
        function: {
          name: call.name,
          arguments: JSON.stringify(call.arguments),
        },
      })),
    };
  return { role: message.role, content: message.content };
}
function geminiContents(messages: Outgoing[]) {
  const contents: { role: 'user' | 'model'; parts: object[] }[] = [];
  for (const message of messages) {
    if (message.role === 'system') continue;
    if (message.role === 'tool') {
      const part = {
        functionResponse: {
          ...(message.toolCallId.startsWith('ordin-')
            ? {}
            : { id: message.toolCallId }),
          name: message.name,
          response: { content: message.content },
        },
      };
      const previous = contents.at(-1);
      // Gemini expects every response to one model turn in a single turn.
      if (
        previous?.role === 'user' &&
        previous.parts.every(item => 'functionResponse' in item)
      )
        previous.parts.push(part);
      else contents.push({ role: 'user', parts: [part] });
      continue;
    }
    if (message.role === 'assistant' && message.toolCalls?.length) {
      contents.push({
        role: 'model',
        parts: [
          ...(message.content ? [{ text: message.content }] : []),
          ...message.toolCalls.map(call => ({
            functionCall: {
              ...(call.id.startsWith('ordin-') ? {} : { id: call.id }),
              name: call.name,
              args: call.arguments,
            },
            ...(call.signature ? { thoughtSignature: call.signature } : {}),
          })),
        ],
      });
      continue;
    }
    contents.push({
      role: message.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: message.content }],
    });
  }
  return contents;
}

/** The conversation as Responses API input items. */
function responsesInput(messages: Outgoing[]) {
  const items: object[] = [];
  for (const message of messages) {
    if (message.role === 'tool') {
      items.push({
        type: 'function_call_output',
        call_id: message.toolCallId,
        output: message.content,
      });
      continue;
    }
    if (message.role === 'assistant' && message.toolCalls?.length) {
      if (message.content)
        items.push({ role: 'assistant', content: message.content });
      for (const call of message.toolCalls)
        items.push({
          type: 'function_call',
          call_id: call.id,
          name: call.name,
          arguments: JSON.stringify(call.arguments),
        });
      continue;
    }
    items.push({ role: message.role, content: message.content });
  }
  return items;
}
/**
 * A request on a ChatGPT plan: the system text goes in `instructions`, the
 * tools in one namespace, and fields the plan route refuses are never sent.
 */
function planBody(
  model: string,
  messages: Outgoing[],
  tools: { name: string; description: string; parameters: unknown }[],
  toolChoice: string | undefined,
  single: boolean
) {
  const instructions = messages
    .filter(message => message.role === 'system')
    .map(message => message.content)
    .join('\n\n');
  const input = responsesInput(
    messages.filter(message => message.role !== 'system')
  ).map(item =>
    (item as { type?: string }).type === 'function_call'
      ? { ...item, namespace: 'ordin' }
      : item
  );
  return {
    model,
    ...(instructions ? { instructions } : {}),
    input,
    ...(tools.length
      ? {
          tools: [
            {
              type: 'namespace',
              name: 'ordin',
              description: 'Tools that work on the matter in Ordin.',
              tools: tools.map(fn => ({ type: 'function', ...fn })),
            },
          ],
          ...(toolChoice ? { tool_choice: toolChoice } : {}),
          ...(single ? { parallel_tool_calls: false } : {}),
        }
      : {}),
  };
}
function completedMessage(choice: unknown) {
  const item = record(choice);
  requireCompleteReply(item.finish_reason);
  return record(item.message);
}

/** A Responses API reply in the Chat Completions message shape. */
function responsesMessage(data: Record<string, unknown>) {
  requireCompleteReply(data.status);
  let text = '';
  let refusal = '';
  const calls: object[] = [];
  for (const item of entries(data.output)) {
    const value = record(item);
    requireCompleteReply(value.status);
    if (value.type === 'function_call')
      calls.push({
        id: value.call_id,
        type: 'function',
        function: { name: value.name, arguments: value.arguments },
      });
    if (value.type === 'message')
      for (const part of entries(value.content)) {
        const content = record(part);
        if (content.type === 'output_text' && typeof content.text === 'string')
          text += content.text;
        if (content.type === 'refusal' && typeof content.refusal === 'string')
          refusal += content.refusal;
      }
  }
  return {
    content: text || null,
    ...(refusal ? { refusal } : {}),
    ...(calls.length ? { tool_calls: calls } : {}),
  } as Record<string, unknown>;
}

/**
 * Thinking effort for a case answer. Choosing what to read next needs less
 * than Claude's default, which spent about 1,600 output tokens a step and was
 * the larger part of a step's price. Writing the answer, where the reasoning
 * over everything found happens, keeps full effort; that step's request
 * already differs from the earlier ones, so it costs no cache reuse.
 */
function caseAgentEffort(final: boolean) {
  return final ? ('high' as const) : ('medium' as const);
}
function gatewayClaude(provider: string, model: string) {
  return isGatewayProvider(provider) && model.startsWith('anthropic/claude-');
}

export async function sendMessages(
  selection: ModelSelection,
  key: string,
  messages: ModelMessage[],
  transport: Transport,
  cancel: AbortSignal,
  options?: ModelOptions,
  claudeEffort?: ClaudeEffort
): Promise<ModelReply> {
  const { provider, model } = selection;
  const signal = AbortSignal.any([
    cancel,
    AbortSignal.timeout(REPLY_TIMEOUT_MS),
  ]);
  let text: unknown;
  const outgoing = outgoingModelMessages(messages, options);
  const agentTools = agentToolList(options);
  const agent = agentTools.length > 0;
  const agentFinal = agent && options?.agentFinal === true;
  if (
    !agent &&
    messages.some(message => message.role === 'tool' || message.toolCalls)
  )
    throw new ModelError('Enter a new message before sending.');
  const planning =
    !agent && !options?.standaloneWork && options?.evidenceTools === true;
  const inspecting =
    !agent &&
    !options?.standaloneWork &&
    PROVIDERS[provider].api !== 'gemini' &&
    options?.inspectOriginal === true;
  const availableTools = inspecting
    ? planning
      ? [...declarations, inspectDeclaration]
      : [inspectDeclaration]
    : declarations;
  const toolUse = planning || inspecting;
  const agentDeclarationList = agentTools.map(name =>
    agentDeclarationFor(name, options?.standaloneWork)
  );
  if (PROVIDERS[provider].api === 'anthropic') {
    const tools = agent ? agentDeclarationList : toolUse ? availableTools : [];
    const message = completedMessage(
      entries(
        (
          await anthropicChat(
            {
              model,
              messages: outgoing.map(item =>
                item.role === 'assistant' && item.toolCalls?.length
                  ? {
                      ...(openAiMessage(item) as object),
                      role: 'assistant',
                      tool_calls: item.toolCalls.map(call => ({
                        id: call.id,
                        function: {
                          name: call.name,
                          arguments: JSON.stringify(call.arguments),
                        },
                        thinking: thinkingFromSignature(call.signature),
                      })),
                    }
                  : (openAiMessage(item) as {
                      role: string;
                      content: string;
                    })
              ),
              ...(tools.length
                ? {
                    tools: tools.map(fn => ({
                      type: 'function',
                      function: fn,
                    })),
                    tool_choice: agent
                      ? agentFinal
                        ? ('none' as const)
                        : ('auto' as const)
                      : planning
                        ? ('required' as const)
                        : ('auto' as const),
                    ...(!agent ? { parallel_tool_calls: false } : {}),
                  }
                : {}),
              ...(agent ? { cache_conversation: true } : {}),
              ...(claudeEffort || agent
                ? {
                    reasoning_effort:
                      claudeEffort ?? caseAgentEffort(agentFinal),
                  }
                : {}),
            },
            key,
            transport,
            signal,
            // The last step's instructions differ from the earlier steps',
            // which makes Claude's earlier thinking invalid: leave it out.
            !agentFinal
          )
        ).choices
      )[0]
    );
    const calls = entries(message.tool_calls);
    if (agent && !agentFinal && calls.length) {
      const parsed = calls.slice(0, 8).map((call, index) => {
        const fn = record(record(call).function);
        return agentToolCall(
          agentTools,
          record(call).id,
          fn.name,
          fn.arguments,
          index === 0 ? message.signature : undefined
        );
      });
      if (parsed.some(call => !call))
        throw new ModelError('The provider requested an invalid case action.');
      return {
        text: typeof message.content === 'string' ? message.content : '',
        toolCalls: parsed as ModelToolCall[],
      };
    }
    if (!agent && toolUse && calls.length) {
      const fn = record(record(calls[0]).function);
      const action = caseAction(fn.name, fn.arguments);
      if (!action)
        throw new ModelError('The provider requested an invalid case action.');
      return { text: '', caseAction: action };
    }
    // Claude cannot be made to call a tool; a reply in words ends the search.
    if (planning) return { text: '', caseAction: { type: 'finish' } };
    text = message.content || message.refusal;
  } else if (PROVIDERS[provider].api === 'openai') {
    const tools = agent ? agentDeclarationList : toolUse ? availableTools : [];
    const toolChoice = agent
      ? agentFinal
        ? 'none'
        : 'auto'
      : planning
        ? 'required'
        : undefined;
    const chat = () =>
      jsonRequest(
        transport,
        providerApiUrl(provider, 'chat/completions'),
        provider,
        key,
        signal,
        {
          model,
          messages: outgoing.map(openAiMessage),
          // Only OpenAI keeps chats unless told not to; others reject the field.
          ...(provider === 'openai' ? { store: false } : {}),
          ...gatewayOptions(provider),
          ...(agent && gatewayClaude(provider, model)
            ? { reasoning_effort: caseAgentEffort(agentFinal) }
            : {}),
          ...(agent
            ? {
                tools: agentDeclarationList.map(fn => ({
                  type: 'function',
                  function: fn,
                })),
                tool_choice: agentFinal ? 'none' : 'auto',
              }
            : toolUse
              ? {
                  tools: availableTools.map(fn => ({
                    type: 'function',
                    function: fn,
                  })),
                  ...(planning ? { tool_choice: 'required' as const } : {}),
                  parallel_tool_calls: false,
                }
              : {}),
        }
      );
    const responses = async () =>
      responsesMessage(
        await jsonRequest(
          transport,
          openAiApiUrl('responses'),
          provider,
          key,
          signal,
          {
            model,
            input: responsesInput(outgoing),
            store: false,
            ...(tools.length
              ? {
                  tools: tools.map(fn => ({ type: 'function', ...fn })),
                  ...(toolChoice ? { tool_choice: toolChoice } : {}),
                  ...(!agent ? { parallel_tool_calls: false } : {}),
                }
              : {}),
          }
        )
      );
    let message: Record<string, unknown>;
    if (provider === 'chatgpt')
      message = responsesMessage(
        await planResponse(
          key,
          planBody(model, outgoing, tools, toolChoice, !agent),
          transport,
          signal
        )
      );
    else if (provider === 'openai' && tools.length && usesResponsesApi(model))
      message = await responses();
    else
      try {
        message = completedMessage(entries((await chat()).choices)[0]);
      } catch (error) {
        if (!(error instanceof ResponsesApiRequired) || provider !== 'openai')
          throw error;
        responsesModels.add(model);
        message = await responses();
      }
    if (agent && !agentFinal) {
      const calls = entries(message.tool_calls)
        .slice(0, 8)
        .map(call => {
          const fn = record(record(call).function);
          return agentToolCall(
            agentTools,
            record(call).id,
            fn.name,
            fn.arguments
          );
        });
      if (calls.length) {
        if (calls.some(call => !call))
          throw new ModelError(
            'The provider requested an invalid case action.'
          );
        return {
          text: typeof message.content === 'string' ? message.content : '',
          toolCalls: calls as ModelToolCall[],
        };
      }
    }
    const toolCall = entries(message.tool_calls)[0];
    if (!agent && toolUse && toolCall) {
      const fn = record(record(toolCall).function);
      const action = caseAction(fn.name, fn.arguments);
      if (!action)
        throw new ModelError('The provider requested an invalid case action.');
      return { text: '', caseAction: action };
    }
    if (planning)
      throw new ModelError('The provider did not choose a case action.');
    text = message.content || message.refusal;
  } else {
    const url =
      'https://generativelanguage.googleapis.com/v1beta/models/' +
      encodeURIComponent(model) +
      ':generateContent';
    const system = outgoing[0]?.role === 'system' ? outgoing[0] : undefined;
    const data = await jsonRequest(transport, url, provider, key, signal, {
      ...(system
        ? { systemInstruction: { parts: [{ text: system.content }] } }
        : {}),
      ...(agent
        ? {
            tools: [{ functionDeclarations: agentDeclarationList }],
            toolConfig: {
              functionCallingConfig: { mode: agentFinal ? 'NONE' : 'AUTO' },
            },
          }
        : planning
          ? {
              tools: [{ functionDeclarations: declarations }],
              toolConfig: { functionCallingConfig: { mode: 'ANY' } },
            }
          : {}),
      contents: geminiContents(outgoing),
    });
    const candidate = record(entries(data.candidates)[0]);
    requireCompleteReply(candidate.finishReason);
    const parts = entries(record(candidate.content).parts);
    if (planning) {
      const fn = record(
        record(parts.find(p => record(p).functionCall)).functionCall
      );
      return { text: '', caseAction: caseAction(fn.name, fn.args) };
    }
    if (agent && !agentFinal) {
      const calls = parts
        .filter(part => record(part).functionCall)
        .slice(0, 8)
        .map(part => {
          const fn = record(record(part).functionCall);
          return agentToolCall(
            agentTools,
            fn.id,
            fn.name,
            fn.args,
            record(part).thoughtSignature
          );
        });
      if (calls.length) {
        if (calls.some(call => !call))
          throw new ModelError(
            'The provider requested an invalid case action.'
          );
        return {
          text: parts
            .map(part => {
              const { text, thought } = record(part);
              return thought !== true && typeof text === 'string' ? text : '';
            })
            .join(''),
          toolCalls: calls as ModelToolCall[],
        };
      }
    }
    text = parts
      .map(part => {
        const { text, thought } = record(part);
        return thought !== true && typeof text === 'string' ? text : '';
      })
      .join('');
  }
  if (typeof text !== 'string' || !text.trim())
    throw new ModelError(
      'The provider returned no answer to display. Try rephrasing the message.'
    );
  return { text: text.trim() };
}
