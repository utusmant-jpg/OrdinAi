import '../theme/kit.css';
import './settings.css';

import {
  TabsContent,
  TabsList,
  TabsRoot,
  TabsTrigger,
} from '@affine/component/ui/tabs';
import {
  AccountIcon,
  AllDocsIcon,
  DoneIcon,
  DownloadIcon,
  EditIcon,
  LockIcon,
  SettingsIcon,
} from '@blocksuite/icons/rc';
import type { ReactNode } from 'react';

import type { GeneralPreferences } from '../preferences';
import type { AssistantPageProps, ShellRoute } from '../workspace-state';
import { EvidenceSettingsView } from './evidence';
import { MemorySettings } from './memory';
import { MobileCompanionSettings } from './mobile';
import { ModelSettingsView } from './models';
import { ProtectionSettings } from './protection';
import { UpdateSettings, type useOrdinUpdates } from './updates';

type Props = Pick<AssistantPageProps, 'state' | 'update'> & {
  route: ShellRoute;
  navigate: (next: ShellRoute) => void;
  updates?: ReturnType<typeof useOrdinUpdates>;
  preferences: GeneralPreferences;
  onPreferencesChange: (next: GeneralPreferences) => void;
  /** Whether the sidebar sits on the right. Shown only with its setter. */
  navRight?: boolean;
  onNavRightChange?: (right: boolean) => void;
};

/** Where Ordin can open, named as the sidebar names them. */
const startPages: [GeneralPreferences['startup'], string][] = [
  ['projects', 'All cases'],
  ['assistant', 'Chat'],
  ['library', 'Files'],
  ['tabular', 'Compare documents'],
  ['workflows', 'Saved prompts'],
];

type Category = {
  id: string;
  /** The plain name shown in the list and as the page heading. */
  label: string;
  /** One line under the name: what this section is for. */
  detail: string;
  /**
   * The earlier name of the section. It stays in the tab's accessible name so
   * packaged checks that open "Models" or "Protection" keep working.
   */
  formerly?: string;
  icon: ReactNode;
  /** Kept in code and routes, left out of the list until it ships. */
  hidden?: boolean;
};

const categories: Category[] = [
  {
    id: 'general',
    label: 'General',
    detail: 'Look and start page',
    icon: <SettingsIcon />,
  },
  {
    id: 'models',
    label: 'AI account',
    detail: 'Connect an AI service',
    formerly: 'Models',
    icon: <AccountIcon />,
  },
  {
    id: 'evidence',
    label: 'Reading your files',
    detail: 'What is sent to the AI service',
    formerly: 'Evidence',
    icon: <AllDocsIcon />,
  },
  {
    id: 'memory',
    label: 'What Ordin remembers',
    detail: 'Your writing preferences',
    formerly: 'Memory',
    icon: <EditIcon />,
  },
  {
    id: 'protection',
    label: 'Privacy and backup',
    detail: 'Keep your work safe',
    formerly: 'Protection',
    icon: <LockIcon />,
  },
  {
    id: 'updates',
    label: 'Updates',
    detail: 'Get the newest version',
    icon: <DownloadIcon />,
  },
  {
    id: 'mobile',
    label: 'Mobile companion',
    detail: 'Coming soon',
    icon: null,
    hidden: true,
  },
];
const listed = categories.filter(category => !category.hidden);

const themes: {
  value: GeneralPreferences['appearance'];
  label: string;
}[] = [
  { value: 'system', label: 'Match my computer' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

/**
 * Three compact previews to choose from. They are pointer shortcuts; the
 * labelled select beside them stays the one control assistive technology and
 * the keyboard use, so there is a single source of truth.
 */
function ThemeTiles({
  value,
  onChange,
}: {
  value: GeneralPreferences['appearance'];
  onChange: (value: GeneralPreferences['appearance']) => void;
}) {
  return (
    <div className="ordin-theme-tiles" aria-hidden="true">
      {themes.map(theme => (
        <button
          key={theme.value}
          type="button"
          tabIndex={-1}
          className="ordin-theme-tile"
          data-theme-preview={theme.value}
          data-selected={value === theme.value || undefined}
          onClick={() => onChange(theme.value)}
        >
          <span className="ordin-theme-tile-art">
            <span className="ordin-theme-tile-window">
              <i />
              <span>
                <b />
                <b />
                <b />
              </span>
            </span>
          </span>
          <span className="ordin-theme-tile-label">
            <span className="ordin-theme-tile-check">
              {value === theme.value && <DoneIcon />}
            </span>
            {theme.label}
          </span>
        </button>
      ))}
    </div>
  );
}

function PanelHead({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <header className="ordin-settings-panel-head">
      <h2>{title}</h2>
      <p>{children}</p>
    </header>
  );
}

export function SettingsPage({
  updates,
  state,
  update,
  route,
  navigate,
  preferences,
  onPreferencesChange,
  navRight = false,
  onNavRightChange,
}: Props) {
  const active = listed.find(category => category.id === route.id) ?? listed[0];
  const tab = active.id;
  const open = (id: string) => navigate({ section: 'settings', id });
  return (
    <div className="ordin-settings-scroll" key={tab}>
      <div className="ordin-settings">
        <TabsRoot
          className="ordin-settings-layout"
          orientation="vertical"
          value={tab}
          onValueChange={open}
        >
          <div className="ordin-settings-nav">
            <h1 className="ok-title">Settings</h1>
            <TabsList
              className="ordin-settings-tabs"
              aria-label="Settings sections"
            >
              {listed.map(category => (
                <TabsTrigger
                  key={category.id}
                  value={category.id}
                  title={category.detail}
                  aria-label={
                    category.formerly
                      ? category.label + ' (' + category.formerly + ')'
                      : category.label
                  }
                >
                  <span className="ordin-settings-tab-icon" aria-hidden="true">
                    {category.icon}
                  </span>
                  <span className="ordin-settings-tab-text">
                    <strong>{category.label}</strong>
                  </span>
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          <TabsContent value="general" className="ordin-settings-general">
            <PanelHead title="General">
              Choose how Ordin looks and opens.
            </PanelHead>
            <section
              className="ordin-settings-group"
              aria-labelledby="ordin-general-look"
            >
              <h3
                id="ordin-general-look"
                className="ordin-settings-group-title"
              >
                Appearance
              </h3>
              <p className="ordin-settings-group-desc">
                Changes apply immediately.
              </p>
              <div className="ordin-theme-choice">
                <select
                  className="ordin-theme-select"
                  id="ordin-setting-appearance"
                  aria-label="Appearance"
                  value={preferences.appearance}
                  onChange={event => {
                    const appearance = event.currentTarget.value;
                    if (
                      appearance === 'system' ||
                      appearance === 'light' ||
                      appearance === 'dark'
                    )
                      onPreferencesChange({ ...preferences, appearance });
                  }}
                >
                  {themes.map(theme => (
                    <option key={theme.value} value={theme.value}>
                      {theme.label}
                    </option>
                  ))}
                </select>
                <ThemeTiles
                  value={preferences.appearance}
                  onChange={appearance =>
                    onPreferencesChange({ ...preferences, appearance })
                  }
                />
              </div>
            </section>
            <section
              className="ordin-settings-group"
              aria-labelledby="ordin-general-start"
            >
              <h3
                id="ordin-general-start"
                className="ordin-settings-group-title"
              >
                Opening Ordin
              </h3>
              <p
                id="ordin-setting-startup-help"
                className="ordin-settings-group-desc"
              >
                Choose your start page.
              </p>
              <div className="ordin-setting-field">
                <select
                  className="ordin-field"
                  id="ordin-setting-startup"
                  aria-label="Startup page: when Ordin opens, show"
                  aria-describedby="ordin-setting-startup-help"
                  value={preferences.startup}
                  onChange={event => {
                    const startup = event.currentTarget.value;
                    const page = startPages.find(([id]) => id === startup);
                    if (page)
                      onPreferencesChange({ ...preferences, startup: page[0] });
                  }}
                >
                  {startPages.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            </section>
            {onNavRightChange && (
              <section
                className="ordin-settings-group"
                aria-labelledby="ordin-general-sidebar"
              >
                <h3
                  id="ordin-general-sidebar"
                  className="ordin-settings-group-title"
                >
                  Sidebar
                </h3>
                <p className="ordin-settings-group-desc">
                  Choose where to show your cases and chats.
                </p>
                <div
                  className="ordin-side-choice"
                  role="radiogroup"
                  aria-labelledby="ordin-general-sidebar"
                >
                  {[false, true].map(right => (
                    <label
                      key={String(right)}
                      className="ordin-side-option"
                      data-side={right ? 'right' : 'left'}
                      data-selected={navRight === right || undefined}
                    >
                      <input
                        type="radio"
                        aria-label={
                          right ? 'Sidebar on the right' : 'Sidebar on the left'
                        }
                        name="ordin-sidebar-side"
                        checked={navRight === right}
                        onChange={() => onNavRightChange(right)}
                      />
                      <span className="ordin-side-art" aria-hidden="true">
                        <i />
                      </span>
                      {right ? 'Right' : 'Left'}
                    </label>
                  ))}
                </div>
              </section>
            )}
          </TabsContent>
          <TabsContent value="models">
            <PanelHead title="AI account">
              Ordin needs an AI service to read your files and answer your
              questions. Connect one here.
            </PanelHead>
            <ModelSettingsView />
          </TabsContent>
          <TabsContent value="mobile">
            <MobileCompanionSettings navigate={navigate} />
          </TabsContent>
          <TabsContent value="memory">
            <PanelHead title="What Ordin remembers">
              Ordin can remember how you like your work done, such as how to
              name your client or how long a memo should be. You can change or
              remove anything here.
            </PanelHead>
            <MemorySettings state={state} update={update} />
          </TabsContent>
          <TabsContent value="evidence">
            <PanelHead title="Reading your files">
              What Ordin sends to your AI service so it can read your case
              files, and what stays on this computer.
            </PanelHead>
            <EvidenceSettingsView
              openModels={() => open('models')}
              openPrivacy={() => open('protection')}
            />
          </TabsContent>
          <TabsContent value="protection">
            <PanelHead title="Privacy and backup">
              Decide when Ordin asks before sending, and keep a protected copy
              of your work.
            </PanelHead>
            <ProtectionSettings state={state} update={update} />
          </TabsContent>
          <TabsContent value="updates">
            <PanelHead title="Updates">
              See which version of Ordin you have and get the newest one.
            </PanelHead>
            <UpdateSettings
              status={updates?.status}
              run={updates?.run}
              asked={updates?.asked}
            />
          </TabsContent>
        </TabsRoot>
      </div>
    </div>
  );
}
