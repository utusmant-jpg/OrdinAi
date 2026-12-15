import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';

import {
  type EvidencePreferences,
  type EvidenceSettings,
  MATTER_LIMITS,
} from '../../shared/ordin-evidence';
import { providerName } from '../../shared/ordin-models';
import { preferredGatewayTranscription } from '../models/gateway';
import { ModelAccessError, ModelError } from '../models/provider';
import {
  encodeEvidenceModel,
  evidenceModelSelection,
  isTranscriptionModel,
  isVisionModel,
  preferredAnthropicModel,
  preferredGeminiAudioModel,
  preferredOpenAiVisionModel,
  preferredOpenRouterModel,
  recommendedAnthropicBulkModel,
  recommendedGeminiBulkModel,
  recommendedOpenAiBulkModel,
  recommendedOpenRouterBulkModel,
} from './catalog';

type Catalog = { connected: boolean; complete: boolean; models: string[] };
function preferences(value: unknown): EvidencePreferences {
  if (!value || typeof value !== 'object') throw new Error();
  const fields = value as Record<string, unknown>;
  if (
    typeof fields.cloudEnabled !== 'boolean' ||
    typeof fields.visualModel !== 'string' ||
    typeof fields.transcriptionModel !== 'string' ||
    (fields.visualModel && !isVisionModel(fields.visualModel)) ||
    (fields.transcriptionModel &&
      !isTranscriptionModel(fields.transcriptionModel)) ||
    (fields.visualModelCleared !== undefined &&
      typeof fields.visualModelCleared !== 'boolean') ||
    (fields.transcriptionModelCleared !== undefined &&
      typeof fields.transcriptionModelCleared !== 'boolean') ||
    (fields.overviewModel !== undefined &&
      (typeof fields.overviewModel !== 'string' ||
        (fields.overviewModel && !isVisionModel(fields.overviewModel)))) ||
    (fields.fileModel !== undefined &&
      (typeof fields.fileModel !== 'string' ||
        (fields.fileModel && !isVisionModel(fields.fileModel)))) ||
    (fields.matterLimit !== undefined &&
      !(MATTER_LIMITS as readonly unknown[]).includes(fields.matterLimit))
  )
    throw new Error();
  return {
    cloudEnabled: fields.cloudEnabled,
    visualModel: fields.visualModel,
    transcriptionModel: fields.transcriptionModel,
    ...(typeof fields.overviewModel === 'string'
      ? { overviewModel: fields.overviewModel }
      : {}),
    ...(typeof fields.fileModel === 'string'
      ? { fileModel: fields.fileModel }
      : {}),
  };
}
export function readEvidenceSettings(
  file: string,
  catalog: Catalog
): EvidenceSettings {
  const visualModels = [
    ...new Set(catalog.models.filter(isVisionModel)),
  ].sort();
  const transcriptionModels = [
    ...new Set(catalog.models.filter(isTranscriptionModel)),
  ].sort();
  const geminiAudio = preferredGeminiAudioModel(
    transcriptionModels
      .map(evidenceModelSelection)
      .filter(selection => selection.provider === 'gemini')
      .map(selection => selection.model)
  );
  const openAiVisualIds = visualModels
    .map(evidenceModelSelection)
    .filter(selection => selection.provider === 'openai')
    .map(selection => selection.model);
  const geminiVisualIds = visualModels
    .map(evidenceModelSelection)
    .filter(selection => selection.provider === 'gemini')
    .map(selection => selection.model);
  const openAiVisual = recommendedOpenAiBulkModel(openAiVisualIds);
  const geminiVisual = recommendedGeminiBulkModel(geminiVisualIds);
  const anthropicVisualIds = visualModels
    .map(evidenceModelSelection)
    .filter(selection => selection.provider === 'anthropic')
    .map(selection => selection.model);
  const anthropicVisual = recommendedAnthropicBulkModel(anthropicVisualIds);
  // Models reached through a router, in the order they are tried: OpenRouter,
  // then Vercel AI Gateway's full list, then its zero-data-retention list.
  // The first with a suitable model supplies the default.
  const routedProviders = [
    'openrouter',
    'vercel',
    'vercel-zdr',
    'vercel-pass',
  ] as const;
  const routedIds = (provider: (typeof routedProviders)[number]) =>
    visualModels
      .map(evidenceModelSelection)
      .filter(selection => selection.provider === provider)
      .map(selection => selection.model);
  const routedPick = (pick: (models: string[]) => string) => {
    for (const provider of routedProviders) {
      const model = pick(routedIds(provider));
      if (model) return encodeEvidenceModel({ provider, model });
    }
    return '';
  };
  const routedVisual = routedPick(recommendedOpenRouterBulkModel);
  const defaultVisual = openAiVisual
    ? encodeEvidenceModel({ provider: 'openai', model: openAiVisual })
    : geminiVisual
      ? encodeEvidenceModel({ provider: 'gemini', model: geminiVisual })
      : anthropicVisual
        ? encodeEvidenceModel({ provider: 'anthropic', model: anthropicVisual })
        : routedVisual || visualModels[0] || '';
  const strongest = preferredOpenAiVisionModel(openAiVisualIds);
  const strongestClaude =
    !openAiVisual && !geminiVisual
      ? preferredAnthropicModel(anthropicVisualIds)
      : '';
  const strongestRouted =
    !openAiVisual && !geminiVisual && !anthropicVisual
      ? routedPick(preferredOpenRouterModel)
      : '';
  const bestVisual = strongest
    ? encodeEvidenceModel({ provider: 'openai', model: strongest })
    : strongestClaude
      ? encodeEvidenceModel({ provider: 'anthropic', model: strongestClaude })
      : strongestRouted;
  // Without Gemini, prefer Whisper: it is the speech model that returns
  // per-segment timestamps, so a quoted line cites the exact second of a
  // recording instead of its whole one-minute interval.
  // Groq runs a newer Whisper with the same timed segments for about a ninth
  // of OpenAI's price, so it comes first when its key is connected.
  const openAiSpeech = [
    'groq:whisper-large-v3-turbo',
    'groq:whisper-large-v3',
    // Through OpenRouter, full Whisper large-v3 costs about 3 cents an hour.
    'openrouter:openai/whisper-large-v3',
    'openrouter:openai/whisper-large-v3-turbo',
    ...['whisper-1', 'gpt-4o-transcribe', 'gpt-4o-mini-transcribe'].flatMap(
      model => ['openai:' + model, model]
    ),
    'mistral:voxtral-mini-latest',
  ].find(id => transcriptionModels.includes(id));
  // Vercel AI Gateway's speech models, full list before the ZDR list.
  const gatewaySpeech = (['vercel', 'vercel-zdr'] as const)
    .map(provider => {
      const model = preferredGatewayTranscription(
        transcriptionModels
          .map(evidenceModelSelection)
          .filter(selection => selection.provider === provider)
          .map(selection => selection.model)
      );
      return model ? encodeEvidenceModel({ provider, model }) : '';
    })
    .find(Boolean);
  const mai = ['vercel', 'vercel-zdr']
    .map(provider => provider + ':microsoft/mai-transcribe-2.5')
    .find(id => transcriptionModels.includes(id));
  const defaultTranscription =
    mai ||
    (geminiAudio
      ? encodeEvidenceModel({ provider: 'gemini', model: geminiAudio })
      : openAiSpeech || gatewaySpeech || transcriptionModels[0] || '');
  // The saved file is read one field at a time. A value this version does not
  // accept (a model from a provider Ordin no longer offers, say) is dropped
  // and its default used, so one stale choice never blanks the whole page.
  // Cloud processing stays off unless the file plainly says it is on.
  let rawFields: Record<string, unknown> = {};
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (raw && typeof raw === 'object' && !Array.isArray(raw))
      rawFields = raw as Record<string, unknown>;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // A damaged file reads as no saved choices; a file that cannot be opened
    // is reported, because saving over it would fail the same way.
    if (code !== 'ENOENT' && !(error instanceof SyntaxError))
      throw new ModelError(
        'Could not read evidence settings. Check access to the Ordin profile.'
      );
  }
  const savedKeys = Object.keys(rawFields);
  const savedModel = (key: string, accepts: (id: string) => boolean) => {
    const value = rawFields[key];
    return typeof value === 'string' && value && accepts(value) ? value : '';
  };
  let saved: EvidencePreferences = savedKeys.length
    ? {
        // Earlier versions only sent selected scanned pages. Never extend that
        // consent to every PDF page or to an unexpected replacement provider.
        cloudEnabled:
          rawFields.cloudEnabled === true &&
          rawFields.fullPageConsent === true &&
          [
            'visualModel',
            'transcriptionModel',
            'overviewModel',
            'fileModel',
          ].every(key => {
            const value = rawFields[key];
            return (
              !value ||
              (typeof value === 'string' &&
                (key === 'transcriptionModel'
                  ? isTranscriptionModel(value)
                  : isVisionModel(value)))
            );
          }),
        visualModel: savedModel('visualModel', isVisionModel),
        transcriptionModel: savedModel(
          'transcriptionModel',
          isTranscriptionModel
        ),
        // An overview model this version does not accept reads as never
        // chosen, so the recommended one is used.
        ...(rawFields.overviewModel === '' ||
        savedModel('overviewModel', isVisionModel)
          ? { overviewModel: savedModel('overviewModel', isVisionModel) }
          : {}),
        ...(savedModel('fileModel', isVisionModel)
          ? { fileModel: savedModel('fileModel', isVisionModel) }
          : {}),
      }
    : {
        cloudEnabled: false,
        visualModel: defaultVisual,
        transcriptionModel: defaultTranscription,
      };
  // Suggest newly available defaults only while automatic processing is
  // off. Connecting a provider must not enable an additional data type
  // or switch an active overview to another provider without a choice.
  if (
    !saved.cloudEnabled &&
    !saved.visualModel &&
    defaultVisual &&
    !(
      savedKeys.includes('visualModel') && rawFields.visualModelCleared === true
    )
  )
    saved = { ...saved, visualModel: defaultVisual };
  if (
    !saved.cloudEnabled &&
    !saved.transcriptionModel &&
    defaultTranscription &&
    !(
      savedKeys.includes('transcriptionModel') &&
      rawFields.transcriptionModelCleared === true
    )
  )
    saved = { ...saved, transcriptionModel: defaultTranscription };
  // A matter's overview reads every file, so it starts on the low-cost
  // recommended model even when pictures use a stronger one.
  if (!saved.cloudEnabled && saved.overviewModel === undefined && defaultVisual)
    saved = { ...saved, overviewModel: defaultVisual };
  // Preserve explicit provider choices through disconnection and partial
  // catalog refreshes. Only an empty choice authorizes inheritance.
  // Ignore legacy caps. Provider billing and rate limits are authoritative.
  for (const key of ['visualModel', 'transcriptionModel'] as const) {
    const choices = key === 'visualModel' ? visualModels : transcriptionModels;
    const value = saved[key];
    if (
      value &&
      !value.includes(':') &&
      choices.includes('openai:' + value) &&
      !choices.includes(value)
    )
      saved = { ...saved, [key]: 'openai:' + value };
  }
  return {
    preferences: saved,
    connected: catalog.connected,
    catalogComplete: catalog.complete,
    visualModels,
    transcriptionModels,
    recommendedVisualModel: defaultVisual || undefined,
    recommendedTranscriptionModel: defaultTranscription || undefined,
    ...(bestVisual && bestVisual !== defaultVisual
      ? { bestVisualModel: bestVisual }
      : {}),
  };
}
export function saveEvidenceSettings(
  file: string,
  input: unknown,
  catalog: Catalog
) {
  let next: EvidencePreferences;
  try {
    next = preferences(input);
  } catch {
    throw new ModelError('Choose supported evidence processing models.');
  }
  const settings = readEvidenceSettings(file, catalog);
  if (
    next.cloudEnabled &&
    (!catalog.connected || (!next.visualModel && !next.transcriptionModel))
  )
    throw new ModelError(
      'Connect a model provider and choose at least one processing model.'
    );
  if (
    next.cloudEnabled &&
    ((next.visualModel && !settings.visualModels.includes(next.visualModel)) ||
      (next.transcriptionModel &&
        !settings.transcriptionModels.includes(next.transcriptionModel)) ||
      (next.overviewModel &&
        !settings.visualModels.includes(next.overviewModel)) ||
      (next.fileModel && !settings.visualModels.includes(next.fileModel)))
  )
    throw new ModelError(
      'Refresh the provider model list and select an available processing model.'
    );
  // A cleared marker is a deliberate opt-out: keep it unless the save
  // actually selects a model. Saves made while no provider is connected must
  // not erase it, or reconnecting would silently restore the default.
  let priorVisualCleared = false;
  let priorTranscriptionCleared = false;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    if (raw && typeof raw === 'object') {
      priorVisualCleared = raw.visualModelCleared === true;
      priorTranscriptionCleared = raw.transcriptionModelCleared === true;
    }
  } catch {
    /* no prior preferences file */
  }
  const persisted = {
    ...next,
    fullPageConsent: next.cloudEnabled,
    visualModelCleared: next.visualModel
      ? false
      : next.cloudEnabled ||
        priorVisualCleared ||
        settings.visualModels.length > 0,
    transcriptionModelCleared: next.transcriptionModel
      ? false
      : next.cloudEnabled ||
        priorTranscriptionCleared ||
        settings.transcriptionModels.length > 0,
  };
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, JSON.stringify(persisted), { flag: 'wx', mode: 0o600 });
    renameSync(temp, file);
  } catch {
    throw new ModelError(
      'Could not save evidence settings. Check access to the Ordin profile.'
    );
  } finally {
    rmSync(temp, { force: true });
  }
  return { ...settings, preferences: next };
}
function cloudGate(settings: EvidenceSettings) {
  if (!settings.preferences.cloudEnabled)
    throw new ModelError(
      'Choose and save your models in Settings → Evidence to start automatic reading.'
    );
  if (!settings.connected)
    throw new ModelError(
      'Connect a model provider in Model settings before processing evidence.'
    );
}
export function processingSelection(
  settings: EvidenceSettings,
  audio: boolean
) {
  const { preferences } = settings;
  cloudGate(settings);
  const value = audio
    ? preferences.transcriptionModel
    : preferences.visualModel;
  if (
    !value ||
    !(audio ? settings.transcriptionModels : settings.visualModels).includes(
      value
    )
  ) {
    const chosen = value ? evidenceModelSelection(value) : undefined;
    const field = audio ? 'Transcription' : 'Documents & images';
    throw new ModelAccessError(
      (chosen
        ? chosen.model +
          ' on ' +
          providerName(chosen.provider) +
          ' is unavailable. '
        : '') +
        'Choose an available processing model in Settings › Evidence › ' +
        field +
        '.'
    );
  }
  return evidenceModelSelection(value);
}
function pinnedReader(settings: EvidenceSettings, chosen: string) {
  cloudGate(settings);
  if (!settings.visualModels.includes(chosen))
    throw new ModelError(
      chosen +
        ' is unavailable. Reconnect the provider or choose another model in Settings › Evidence.'
    );
  return evidenceModelSelection(chosen);
}

export function overviewSelection(settings: EvidenceSettings) {
  const chosen = settings.preferences.overviewModel;
  return chosen
    ? pinnedReader(settings, chosen)
    : processingSelection(settings, false);
}

export function fileReadingSelection(settings: EvidenceSettings) {
  const chosen = settings.preferences.fileModel;
  return chosen ? pinnedReader(settings, chosen) : overviewSelection(settings);
}
export function processingModel(settings: EvidenceSettings, audio: boolean) {
  return processingSelection(settings, audio).model;
}
