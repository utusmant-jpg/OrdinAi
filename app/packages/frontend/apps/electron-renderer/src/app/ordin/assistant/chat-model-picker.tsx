import './composer-controls.css';

import type { ModelSelection } from '@affine/electron/ordin-models';
import { useMemo, useState } from 'react';

import { shortModelName } from '../model-menu';
import { ModelChoice, modelKey, textOptions } from '../settings/model-choice';
import type {
  AssistantPageProps,
  ShellRoute,
  Thread,
} from '../workspace-state';
import { providerName } from './conversation';
import { useDefaultModel } from './use-default-model';

export function useChatModel(
  thread: Thread | undefined,
  route: ShellRoute,
  update: AssistantPageProps['update']
) {
  const config = useDefaultModel();
  const [newChat, setNewChat] = useState<{
    route: ShellRoute;
    selection?: ModelSelection;
  }>();
  const selectedOverride = thread
    ? thread.modelOverride
    : newChat?.route === route
      ? newChat.selection
      : undefined;
  const options =
    selectedOverride && config.settings?.providers[selectedOverride.provider];
  const available =
    selectedOverride &&
    options?.connected &&
    options.models.includes(selectedOverride.model);
  const configuredDefault = config.selection;
  const defaultValid =
    configuredDefault &&
    config.settings?.providers[configuredDefault.provider]?.connected &&
    config.settings.providers[configuredDefault.provider]?.models.includes(
      configuredDefault.model
    );
  const selection = selectedOverride
    ? available
      ? selectedOverride
      : undefined
    : defaultValid
      ? configuredDefault
      : undefined;
  function choose(selection?: ModelSelection) {
    if (!thread) {
      setNewChat({ route, selection });
      return;
    }
    update(state => ({
      ...state,
      threads: state.threads.map(item =>
        item.id === thread.id ? { ...item, modelOverride: selection } : item
      ),
    }));
  }
  return {
    ...config,
    selection,
    configuredDefault,
    selectedOverride,
    choose,
    error:
      config.error ??
      (selectedOverride && !available && config.settings
        ? 'Choose an available model for this chat.'
        : undefined),
  };
}

/**
 * The model for this chat. Its button is kept out of sight beside the
 * composer's Options menu, whose "AI model" entry presses it; screen readers
 * and scripts can still reach it by name.
 */
export function ChatModelPicker({
  model,
  onSettings,
}: {
  model: ReturnType<typeof useChatModel>;
  onSettings: () => void;
}) {
  const { settings, selection, selectedOverride } = model;
  const options = useMemo(
    () => (settings ? textOptions(settings) : []),
    [settings]
  );
  if (!options.length) {
    return (
      <button
        type="button"
        className="ordin-model-trigger"
        tabIndex={-1}
        aria-label="Model settings"
        onClick={onSettings}
      >
        Connect a model
      </button>
    );
  }
  const full = selection
    ? providerName(selection.provider) + ' · ' + selection.model
    : 'Choose a model';
  const current = options.find(
    item => item.value === modelKey(model.configuredDefault)
  );
  return (
    <ModelChoice
      title="AI model for this chat"
      scope="Only changes this chat"
      label="Chat model"
      options={options}
      value={modelKey(selectedOverride)}
      fallback={{
        label: 'Use the usual model',
        detail: current
          ? shortModelName(current.model) + ' · ' + current.group
          : 'Not available',
      }}
      onChange={id =>
        model.choose(options.find(item => item.value === id)?.selection)
      }
      onConnections={onSettings}
      trigger={
        <button
          type="button"
          className="ordin-model-pill"
          tabIndex={-1}
          data-unavailable={!selection || undefined}
          aria-label={'Model: ' + full + '. Change model'}
        >
          {selection
            ? shortModelName(selection.model)
            : selectedOverride
              ? 'Model unavailable'
              : 'Choose model'}
        </button>
      }
    />
  );
}
