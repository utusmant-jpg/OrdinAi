import {
  isProviderId,
  type ModelSelection,
  type ProviderId,
} from '../../shared/ordin-models';

export function encodeEvidenceModel(selection: ModelSelection) {
  return selection.provider + ':' + selection.model;
}
export function evidenceModelSelection(id: string): ModelSelection {
  const separator = id.indexOf(':');
  if (separator > 0) {
    const provider = id.slice(0, separator);
    if (isProviderId(provider))
      return { provider, model: id.slice(separator + 1) };
  }
  return { provider: 'openai', model: id };
}

function openAiVision(id: string) {
  // These model families accept image inputs at Chat Completions; exclude text-only and endpoint-specific variants.
  return /^(?:gpt-4o(?:-mini)?|gpt-4\.1(?:-mini|-nano)?|gpt-4-turbo|gpt-[5-9](?:\.\d+)?(?:-mini|-nano|-terra|-luna)?)(?:-\d{4}-\d{2}-\d{2})?$/.test(
    id
  );
}
function openAiTranscription(id: string) {
  return /^(?:whisper-1|gpt-4o(?:-mini)?-transcribe(?:-\d{4}-\d{2}-\d{2})?)$/.test(
    id
  );
}
function geminiBaseMultimodal(id: string) {
  return (
    (/^gemini-(?:\d+(?:\.\d+)?-)?(?:pro|flash)(?:-latest)?$/.test(id) ||
      /^gemini-4-(?:carbon|hydrogen|neon)$/.test(id)) &&
    !/(image|tts|live|transcribe)/.test(id)
  );
}
export function isGeminiAudioModel(id: string) {
  return (
    geminiBaseMultimodal(id) || /^gemini-\d+(?:\.\d+)?-transcribe$/.test(id)
  );
}
export function isGeminiVisionModel(id: string) {
  return geminiBaseMultimodal(id);
}
// Other providers' model lists are sorted into picture and speech models when
// the key is connected; only their saved media list reaches these checks.
export const compatibleSpeech =
  /whisper|transcri|voxtral|scribe|parakeet|chirp|[-/]asr\b|[-/]stt\b|-speech\b|^(?:assemblyai|deepgram)\//i;
export function isProviderVisionModel(provider: ProviderId, id: string) {
  if (provider === 'openai') return openAiVision(id);
  if (provider === 'gemini') return isGeminiVisionModel(id);
  // Every Claude model reads images; none transcribes audio.
  if (provider === 'anthropic') return id.startsWith('claude-');
  return !compatibleSpeech.test(id);
}
export function isProviderTranscriptionModel(provider: ProviderId, id: string) {
  if (provider === 'openai') return openAiTranscription(id);
  if (provider === 'gemini') return isGeminiAudioModel(id);
  if (provider === 'anthropic') return false;
  return compatibleSpeech.test(id);
}
export function isVisionModel(value: string) {
  const selection = evidenceModelSelection(value);
  return isProviderVisionModel(selection.provider, selection.model);
}
export function isTranscriptionModel(value: string) {
  const selection = evidenceModelSelection(value);
  return isProviderTranscriptionModel(selection.provider, selection.model);
}

function numericVersion(id: string) {
  const match = /^gpt-(\d+)(?:\.(\d+))?/.exec(id);
  return match
    ? { major: Number(match[1]), minor: Number(match[2] ?? 0) }
    : undefined;
}
function tier(id: string) {
  return /-(?:nano|luna)\b/.test(id) ? 0 : /-(?:mini|terra)\b/.test(id) ? 1 : 2;
}
/**
 * The model Ordin recommends for bulk evidence work: reading every page,
 * photo and sampled video frame, and keeping the case overview current. On a
 * real matter the small current models read the same detail (overlay
 * timestamps, names, contradictions) as the largest model at a twentieth of
 * the price or less, so the cheapest capable one is recommended.
 */
export function recommendedOpenAiBulkModel(models: string[]) {
  const available = models.filter(openAiVision);
  // The newest luna first: on the test matter gpt-6-luna read every bodycam
  // overlay timestamp and found the same contradictions as far larger models.
  const luna = available
    .map(id => ({ id, version: /^gpt-(\d+)(?:\.(\d+))?-luna$/.exec(id) }))
    .filter((item): item is { id: string; version: RegExpExecArray } =>
      Boolean(item.version)
    )
    .sort(
      (a, b) =>
        Number(b.version[1]) - Number(a.version[1]) ||
        Number(b.version[2] ?? 0) - Number(a.version[2] ?? 0)
    );
  if (luna[0]) return luna[0].id;
  for (const preferred of [
    'gpt-5.4-mini',
    'gpt-5-mini',
    'gpt-4.1-mini',
    'gpt-4o-mini',
  ])
    if (available.includes(preferred)) return preferred;
  return preferredOpenAiVisionModel(models);
}
/** The strongest vision model: offered as the best-quality choice. */
export function preferredOpenAiVisionModel(models: string[]) {
  const ranked: {
    id: string;
    major: number;
    minor: number;
    tier: number;
  }[] = [];
  for (const id of models.filter(openAiVision)) {
    const version = numericVersion(id);
    if (version) ranked.push({ id, ...version, tier: tier(id) });
  }
  ranked.sort(
    (a, b) =>
      b.major - a.major ||
      b.minor - a.minor ||
      b.tier - a.tier ||
      a.id.localeCompare(b.id)
  );
  return ranked[0]?.id || models.find(openAiVision) || '';
}

function versioned(id: string) {
  const match = /^gemini-(\d+)(?:\.(\d+))?-(pro|flash)(?:-latest)?$/.exec(id);
  return match
    ? {
        major: Number(match[1]),
        minor: Number(match[2] ?? 0),
        pro: match[3] === 'pro' ? 1 : 0,
      }
    : undefined;
}
function claudeVersion(id: string) {
  const match =
    /^claude-(haiku|sonnet|opus|fable)-(\d+)(?:-(\d))?(?:-\d{8})?$/.exec(id);
  return match
    ? {
        family: match[1],
        major: Number(match[2]),
        minor: Number(match[3] ?? 0),
      }
    : undefined;
}
function newestClaude(models: string[], families: string[]) {
  for (const family of families) {
    const found = models
      .map(id => ({ id, version: claudeVersion(id) }))
      .filter(
        (
          item
        ): item is {
          id: string;
          version: NonNullable<ReturnType<typeof claudeVersion>>;
        } => item.version?.family === family
      )
      .sort(
        (a, b) =>
          b.version.major - a.version.major ||
          b.version.minor - a.version.minor ||
          // An undated alias before a dated snapshot of the same version.
          a.id.length - b.id.length
      );
    if (found[0]) return found[0].id;
  }
  return '';
}
/**
 * Claude's bulk choice: the newest Haiku, the low-cost model that reads
 * frames, photos and pages; Sonnet when the key has no Haiku.
 */
export function recommendedAnthropicBulkModel(models: string[]) {
  const available = models.filter(id => id.startsWith('claude-'));
  return (
    newestClaude(available, ['haiku', 'sonnet', 'opus', 'fable']) ||
    available[0] ||
    ''
  );
}
/** Claude's strongest reading choice, offered for chat and best quality. */
export function preferredAnthropicModel(models: string[]) {
  return newestClaude(
    models.filter(id => id.startsWith('claude-')),
    ['opus', 'sonnet', 'fable', 'haiku']
  );
}
/** Gemini's bulk choice: the newest Flash model, which reads images well. */
export function recommendedGeminiBulkModel(models: string[]) {
  const available = models.filter(isGeminiVisionModel);
  if (available.includes('gemini-flash-latest')) return 'gemini-flash-latest';
  const flash = available
    .map(id => ({ id, version: versioned(id) }))
    .filter(
      (
        item
      ): item is {
        id: string;
        version: NonNullable<ReturnType<typeof versioned>>;
      } => !!item.version && !item.version.pro
    )
    .sort(
      (a, b) =>
        b.version.major - a.version.major || b.version.minor - a.version.minor
    );
  return flash[0]?.id || available[0] || '';
}
export function preferredGeminiAudioModel(models: string[]) {
  const available = models.filter(isGeminiAudioModel);
  // Gemini 4 multimodal models produced the most reliable timestamped speech
  // and non-speech sound segmentation in packaged-provider audio verification.
  for (const preferred of [
    'gemini-4-carbon',
    'gemini-4-hydrogen',
    'gemini-4-neon',
    'gemini-pro-latest',
  ])
    if (available.includes(preferred)) return preferred;
  const ranked: {
    id: string;
    version: { major: number; minor: number; pro: number };
  }[] = [];
  for (const id of available) {
    const version = versioned(id);
    if (version) ranked.push({ id, version });
  }
  ranked.sort(
    (a, b) =>
      b.version.major - a.version.major ||
      b.version.minor - a.version.minor ||
      b.version.pro - a.version.pro ||
      a.id.localeCompare(b.id)
  );
  return ranked[0]?.id || available[0] || '';
}

/** Newest first: "openai/gpt-6.2-luna" before "openai/gpt-6-luna". */
function newestMatching(models: string[], pattern: RegExp) {
  return models
    .filter(id => pattern.test(id))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0];
}
/**
 * OpenRouter's bulk choice for frames, photos, pages and the overview: the
 * newest GPT Luna (the model measured on the test matter), then Claude Haiku
 * and Gemini Flash-Lite, all about $0.10 to $0.30 per million tokens.
 */
export function recommendedOpenRouterBulkModel(models: string[]) {
  for (const pattern of [
    /^openai\/gpt-\d+(?:\.\d+)?-luna$/,
    /^anthropic\/claude-haiku-[\d.]+$/,
    /^google\/gemini-[\d.]+-flash-lite$/,
  ]) {
    const found = newestMatching(models, pattern);
    if (found) return found;
  }
  return '';
}
/** OpenRouter's strongest reading choice, offered as best quality. */
export function preferredOpenRouterModel(models: string[]) {
  for (const pattern of [
    /^openai\/gpt-\d+(?:\.\d+)?-sol$/,
    /^anthropic\/claude-sonnet-[\d.]+$/,
  ]) {
    const found = newestMatching(models, pattern);
    if (found) return found;
  }
  return '';
}
