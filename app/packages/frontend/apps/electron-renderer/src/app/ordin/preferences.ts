import { SECTIONS, type WorkspaceSection } from './workspace-state';

export type GeneralPreferences = {
  appearance: 'system' | 'light' | 'dark';
  startup: WorkspaceSection;
};

export const PREFERENCES_KEY = 'ordin.general-preferences.v1';
// Ordin opens on the list of cases: every task starts by picking one.
const defaults: GeneralPreferences = {
  appearance: 'system',
  startup: 'projects',
};

export function readPreferences(): GeneralPreferences {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? '{}');
    return {
      appearance:
        saved?.appearance === 'light' || saved?.appearance === 'dark'
          ? saved.appearance
          : 'system',
      startup:
        SECTIONS.find(section => section === saved?.startup) ??
        defaults.startup,
    };
  } catch {
    return { ...defaults };
  }
}

export function applyAppearance(
  appearance: GeneralPreferences['appearance'],
  systemDark: boolean
) {
  const theme =
    appearance === 'system' ? (systemDark ? 'dark' : 'light') : appearance;
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  window.ordinWorkspace?.setChrome?.(theme).catch(() => undefined);
}
