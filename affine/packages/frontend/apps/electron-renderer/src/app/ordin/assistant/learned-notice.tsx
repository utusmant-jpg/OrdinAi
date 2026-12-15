import type { LearnedNote } from './counsel-memory';

/**
 * Under a reply: what Ordin will remember from counsel's message, so it is
 * never a silent change. Undo forgets it; Settings › Memory edits it.
 */
export function LearnedNotice({
  notes,
  onUndo,
  onOpenMemory,
}: {
  notes: LearnedNote[];
  onUndo: () => void;
  onOpenMemory?: () => void;
}) {
  return (
    <section className="ordin-learned" aria-label="Remembered for next time">
      <p className="ordin-learned-head">
        <span>Ordin will remember this for next time</span>
        <span className="ordin-learned-actions">
          {onOpenMemory && (
            <button
              type="button"
              className="o-btn"
              data-size="sm"
              data-variant="ghost"
              aria-label="Memory"
              onClick={onOpenMemory}
            >
              See everything Ordin remembers
            </button>
          )}
          <button
            type="button"
            className="o-btn"
            data-size="sm"
            onClick={onUndo}
          >
            Undo
          </button>
        </span>
      </p>
      <ul>
        {notes.map(note => (
          <li key={note.id}>
            <span className="ordin-learned-skill">{note.skill}</span>
            <span>{note.text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
