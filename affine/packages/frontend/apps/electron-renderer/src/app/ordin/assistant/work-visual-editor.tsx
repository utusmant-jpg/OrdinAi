import {
  isStandaloneWorkId,
  type VisualEdit,
  type WorkProduct,
} from '@affine/electron/ordin-work';
import { useState } from 'react';

export function VisualEditor({
  work,
  saved,
}: {
  work: WorkProduct & { visualEdit: VisualEdit };
  saved: (work: WorkProduct) => void;
}) {
  const [draft, setDraft] = useState(work.visualEdit);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  // IPC returns a fresh object after saving. Equality by reference would
  // enable Save again and let repeated clicks fill the undo stack.
  const unchanged = JSON.stringify(draft) === JSON.stringify(work.visualEdit);
  const submit = async (change: VisualEdit | 'undo') => {
    const bridge = window.ordinWork;
    if (!bridge || busy) return;
    setBusy(true);
    setStatus('Checking the revised picture…');
    try {
      const result = await bridge.editVisual(
        work.projectId,
        work.id,
        work.updatedAt,
        change
      );
      if (!result.ok) {
        setStatus(result.error);
        return;
      }
      if (result.value.visualEdit) setDraft(result.value.visualEdit);
      saved(result.value);
      setStatus(
        change === 'undo' ? 'Previous version restored.' : 'Changes saved.'
      );
    } finally {
      setBusy(false);
    }
  };
  const apply = (change: VisualEdit | 'undo') => {
    submit(change).catch(() =>
      setStatus('Reopen the picture to check whether the edit was saved.')
    );
  };
  return (
    <details className="ordin-work-editor">
      <summary>Edit picture</summary>
      <fieldset disabled={busy}>
        <label>
          Title
          <input
            value={draft.title}
            maxLength={200}
            onChange={e => setDraft({ ...draft, title: e.target.value })}
          />
        </label>
        <label>
          Highlight color
          <select
            value={draft.accent}
            onChange={e =>
              setDraft({
                ...draft,
                accent: e.target.value as VisualEdit['accent'],
              })
            }
          >
            <option value="red">Red</option>
            <option value="blue">Blue</option>
            <option value="teal">Teal</option>
          </select>
        </label>
        <label>
          Layout
          <select
            value={draft.layout}
            onChange={e =>
              setDraft({
                ...draft,
                layout: e.target.value as VisualEdit['layout'],
              })
            }
          >
            <option value="compact">Compact</option>
            <option value="standard">Standard</option>
            <option value="spacious">Spacious</option>
          </select>
        </label>
        {!isStandaloneWorkId(work.projectId) && draft.items.length > 0 && (
          <p>
            Edited labels must match the wording of their cited source. Keep
            dates, identifiers and source markers unchanged.
          </p>
        )}
        {draft.items.map((item, index) => {
          const patch = (values: Partial<typeof item>) =>
            setDraft({
              ...draft,
              items: draft.items.map((row, i) =>
                i === index ? { ...row, ...values } : row
              ),
            });
          return (
            <div key={index}>
              <label>
                <input
                  type="checkbox"
                  checked={item.visible}
                  onChange={e => patch({ visible: e.target.checked })}
                />{' '}
                Show item {index + 1}
              </label>
              <input
                aria-label={'Label for item ' + (index + 1)}
                value={item.label}
                disabled={!item.visible}
                maxLength={200}
                onChange={e => patch({ label: e.target.value })}
              />
            </div>
          );
        })}
        <div className="ordin-work-card-actions">
          <button
            type="button"
            className="o-btn"
            data-variant="primary"
            disabled={!draft.title.trim() || unchanged}
            onClick={() => apply(draft)}
          >
            Save changes
          </button>
          <button
            type="button"
            className="o-btn"
            disabled={!work.visualHistory?.length}
            onClick={() => apply('undo')}
          >
            Undo last save
          </button>
        </div>
      </fieldset>
      <p role="status">{status}</p>
    </details>
  );
}
