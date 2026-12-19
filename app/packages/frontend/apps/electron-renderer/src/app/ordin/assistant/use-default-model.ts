import type {
  ModelSelection,
  ModelSettings,
} from '@affine/electron/ordin-models';
import { useEffect, useState } from 'react';

type DefaultModel = {
  loading?: boolean;
  selection?: ModelSelection;
  settings?: ModelSettings;
  error?: string;
};

export function useDefaultModel() {
  const [model, setModel] = useState<DefaultModel>(() => ({
    loading: !!window.ordinModels,
  }));
  useEffect(() => {
    const bridge = window.ordinModels;
    if (!bridge) return;
    let version = 0;
    const refresh = () => {
      const operation = ++version;
      bridge
        .getSettings()
        .then(result => {
          if (operation !== version) return;
          if (!result.ok) {
            setModel({ error: result.error });
            return;
          }
          const selection = result.value.defaultModel;
          const provider =
            selection && result.value.providers[selection.provider];
          setModel({
            settings: result.value,
            selection:
              selection &&
              provider?.connected &&
              provider.models.includes(selection.model)
                ? selection
                : undefined,
          });
        })
        .catch(() => {
          if (operation === version)
            setModel({ error: 'Model settings could not be loaded.' });
        });
    };
    refresh();
    window.addEventListener('ordin-models-changed', refresh);
    return () => {
      version++;
      window.removeEventListener('ordin-models-changed', refresh);
    };
  }, []);
  return model;
}
