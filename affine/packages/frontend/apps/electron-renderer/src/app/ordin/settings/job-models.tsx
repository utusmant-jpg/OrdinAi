import {
  type EvidencePreferences,
  type EvidenceSettings,
} from '@affine/electron/ordin-evidence';
import { providerName } from '@affine/electron/ordin-models';
import { formatCost, workEstimate } from '@affine/electron/ordin-pricing';

import { evidenceMenu, shortModelName } from '../model-menu';
import { ModelChoice, type ModelOption } from './model-choice';

export type JobModelKey =
  | 'visualModel'
  | 'transcriptionModel'
  | 'overviewModel'
  | 'fileModel';
export type EvidenceChoiceKey = JobModelKey;

function split(id: string) {
  const separator = id.indexOf(':');
  return separator > 0
    ? { provider: id.slice(0, separator), model: id.slice(separator + 1) }
    : { provider: 'openai', model: id };
}

/** "GPT 6 Luna" for a stored `provider:model` id. */
export function evidenceModelName(id: string) {
  return shortModelName(split(id).model);
}

/** "About $0.95 per 1,000 video frames" for the chosen model, if priced. */
export function jobCostHint(key: JobModelKey, id: string | undefined) {
  if (!id) return '';
  const { provider, model } = split(id);
  const work =
    key === 'transcriptionModel'
      ? 'audio-hour'
      : key === 'overviewModel'
        ? 'overview'
        : key === 'fileModel'
          ? 'file'
          : 'frames';
  const cost = workEstimate(provider, model, work);
  if (cost === undefined) return '';
  return (
    'About ' +
    formatCost(cost) +
    (provider === 'vercel-pass' ? ' in plan credit' : '') +
    (work === 'audio-hour'
      ? ' per hour of recordings'
      : work === 'overview'
        ? ' per 1,000 pages read'
        : work === 'file'
          ? ' per 100 files read'
          : ' per 1,000 photos or video frames')
  );
}

function jobOptions(
  choices: readonly string[],
  recommended?: string
): ModelOption[] {
  return evidenceMenu(choices, choices).flatMap(({ provider, options }) =>
    options.map(option => ({
      value: option.id,
      model: option.model,
      group: providerName(provider),
      recommended: option.id === recommended,
    }))
  );
}

const rows: {
  key: JobModelKey;
  label: string;
  note: string;
}[] = [
  {
    key: 'visualModel',
    label: 'Documents, photos and video',
    note: 'Reads PDF pages, photos and frames from videos.',
  },
  {
    key: 'transcriptionModel',
    label: 'Recordings',
    note: 'Writes down what is said in audio and video.',
  },
  {
    key: 'overviewModel',
    label: 'Case overview',
    note: 'Builds the people, timeline and conflicts you see in the Review.',
  },
  {
    key: 'fileModel',
    label: 'Questions about every file',
    note: 'Reads each file on its own when you ask about all of them. Saved results are used again when possible.',
  },
];

export function JobModelRows({
  settings,
  preferences,
  disabled,
  onChange,
  onConnections,
  view = 'evidence',
}: {
  settings: EvidenceSettings;
  preferences: EvidencePreferences;
  disabled: boolean;
  onChange: (key: EvidenceChoiceKey, value: string | number) => void;
  onConnections?: () => void;
  view?: 'models' | 'spending' | 'evidence';
}) {
  const entries = rows.map(({ key, label, note }) => {
    const audio = key === 'transcriptionModel';
    const choices = audio
      ? settings.transcriptionModels
      : settings.visualModels;
    const recommended = audio
      ? settings.recommendedTranscriptionModel
      : settings.recommendedVisualModel;
    const value = preferences[key] ?? '';
    const inherited =
      key === 'overviewModel'
        ? preferences.visualModel
        : key === 'fileModel'
          ? preferences.overviewModel || preferences.visualModel
          : undefined;
    const effective = value || inherited;
    const missing = effective && !choices.includes(effective);
    const info = effective && split(effective);
    const description = info
      ? shortModelName(info.model) + ' · ' + providerName(info.provider)
      : undefined;
    if (view === 'spending') {
      const estimate =
        info && info.provider === 'vercel-pass'
          ? 'Uses Token Pass while credit is available'
          : jobCostHint(key, effective);
      return (
        <div key={key} className="ordin-setting-row">
          <span className="ordin-setting-text">
            <strong>{label}</strong>
            <span>{description || 'Off'}</span>
          </span>
          <span className="ordin-job-cost">
            {missing
              ? 'Unavailable'
              : effective
                ? estimate || 'Estimate unavailable'
                : 'Not used'}
          </span>
        </div>
      );
    }
    const fallback =
      key === 'overviewModel'
        ? 'Same as documents, photos and video'
        : key === 'fileModel'
          ? 'Same as case overview'
          : 'Off';
    return (
      <div key={key} className="ordin-setting-row">
        <span className="ordin-setting-text">
          <strong>{label}</strong>
          <span>
            {audio && info && info.model === 'microsoft/mai-transcribe-2.5'
              ? 'Writes down what is said, names the speakers and times each word.'
              : note}
          </span>
          {missing && (
            <span className="ordin-setting-warn">
              This model is no longer available. Choose another one.
            </span>
          )}
          {!choices.length && !missing && (
            <span className="ordin-setting-warn">
              Your AI account has no model for this. Connect another account to
              use it.
            </span>
          )}
        </span>
        <ModelChoice
          label={label + ' model'}
          title={label}
          disabled={disabled}
          value={value}
          options={jobOptions(choices, recommended)}
          fallback={{
            label: fallback,
            detail: inherited !== undefined ? description || 'Off' : undefined,
          }}
          scope={
            view === 'evidence' ? 'Applies when you press Save' : undefined
          }
          onConnections={onConnections}
          onChange={next => onChange(key, next)}
        />
      </div>
    );
  });
  if (view === 'spending') return entries;
  return (
    <>
      {entries.slice(0, 2)}
      <details className="ordin-model-detail">
        <summary>More model choices</summary>
        {entries.slice(2)}
      </details>
    </>
  );
}
