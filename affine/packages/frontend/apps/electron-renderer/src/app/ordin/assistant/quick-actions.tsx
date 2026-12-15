import { Modal } from '@affine/component/ui/modal';
import {
  AllDocsIcon,
  EditIcon,
  MultiPeopleIcon,
  PlusIcon,
  SearchIcon,
  TableIcon,
  TimelineIcon,
} from '@blocksuite/icons/rc';
import { type ReactElement, useState } from 'react';

import { QUICK_ACTIONS } from '../workspace-state';

// Presentation for the built-in starters. Custom prompts get a neutral icon
// and no description.
export const starterLook: Record<string, { icon: ReactElement; hint: string }> =
  {
    'Discovery chronology': {
      icon: <TimelineIcon />,
      hint: 'Dated timeline with a source for each entry',
    },
    'Compare witness accounts': {
      icon: <MultiPeopleIcon />,
      hint: 'Who said what, and where accounts conflict',
    },
    'Identify evidence gaps': {
      icon: <SearchIcon />,
      hint: 'Referenced items missing from discovery',
    },
    'Build an exhibit index': {
      icon: <TableIcon />,
      hint: 'Identifiers, descriptions and locations',
    },
    Proofread: { icon: <EditIcon />, hint: 'Clarity, grammar and consistency' },
    'Compare Documents': {
      icon: <AllDocsIcon />,
      hint: 'Changes that affect meaning',
    },
  };

// Chooses the saved prompts offered by the composer's / menu. Mount it only
// while open so each opening starts from what is saved.
export function SavedPromptsDialog({
  actions,
  onOpenChange,
  onChange,
}: {
  actions: string[];
  onOpenChange: (open: boolean) => void;
  onChange: (actions: string[]) => void;
}) {
  const [selected, setSelected] = useState(actions);
  const [choices, setChoices] = useState(() => [
    ...new Set([...QUICK_ACTIONS, ...actions]),
  ]);
  const [custom, setCustom] = useState('');
  const addCustom = () => {
    const label = custom.trim();
    if (!label) return;
    if (!choices.includes(label)) setChoices([...choices, label]);
    if (!selected.includes(label)) setSelected([...selected, label]);
    setCustom('');
  };
  return (
    <Modal
      open
      onOpenChange={onOpenChange}
      title="Saved questions"
      description="Questions you ask often. Tick the ones you want, then type / in the question box to use one."
      descriptionClassName="ordin-dialog-description"
      contentOptions={{ className: 'ordin-quick-config' }}
      width={520}
    >
      <div className="ordin-assistant-choices">
        {choices.map(label => (
          <label className="ordin-assistant-choice" key={label}>
            <input
              type="checkbox"
              checked={selected.includes(label)}
              onChange={event => {
                setSelected(
                  event.target.checked
                    ? [...selected, label]
                    : selected.filter(item => item !== label)
                );
              }}
            />
            <span>{label}</span>
          </label>
        ))}
      </div>
      <label
        className="ordin-assistant-field-label"
        htmlFor="ordin-custom-action"
      >
        Add your own
      </label>
      <div className="ordin-assistant-input-row">
        <input
          className="ordin-assistant-input"
          id="ordin-custom-action"
          aria-label="Custom prompt"
          placeholder="Type a question you ask often"
          value={custom}
          onChange={event => setCustom(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              addCustom();
            }
          }}
        />
        <button
          type="button"
          className="o-btn"
          aria-label="Add custom prompt"
          disabled={!custom.trim()}
          onClick={addCustom}
        >
          <PlusIcon aria-hidden="true" />
          Add
        </button>
      </div>
      <div className="ordin-assistant-dialog-footer">
        <button
          type="button"
          className="o-btn"
          data-variant="ghost"
          onClick={() => onOpenChange(false)}
        >
          Cancel
        </button>
        <button
          type="button"
          className="o-btn"
          data-variant="primary"
          onClick={() => {
            onChange(choices.filter(label => selected.includes(label)));
            onOpenChange(false);
          }}
        >
          Save changes
        </button>
      </div>
    </Modal>
  );
}
