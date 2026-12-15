import type { CaseBrainCitation } from '@affine/electron/ordin-case-brain';
import { useState } from 'react';

import { useDocumentDock } from '../document-dock';
import type {
  LibraryFile,
  Project,
  ReviewBookmark,
  SectionPageProps,
} from '../workspace-state';
import { FilePager, usePagedItems } from './file-browser';
import { CiteChip } from './review-suite-ui';

type Props = Pick<SectionPageProps, 'update'> & { project: Project };
const key = (c: CaseBrainCitation) =>
  JSON.stringify([
    c.sourceId,
    c.locator,
    c.quote,
    c.originalHash,
    c.readingHash,
  ]);

/** Keep a cited snapshot independent of later model revisions or reordering. */
export function SaveReview({
  project,
  update,
  text,
  citations,
}: Props & { text: string; citations: CaseBrainCitation[] }) {
  const label = text.trim();
  if (
    !label ||
    !citations.length ||
    citations.some(c => c.projectId !== project.id || !c.sourceId)
  )
    return null;
  const links = new Map(citations.map(c => [key(c), c]));
  const contains = (p: Project) =>
    p.reviewBookmarks?.some(
      b =>
        b.text === label &&
        b.citations.length === links.size &&
        b.citations.every(c => links.has(key(c)))
    );
  const saved = contains(project);
  function save() {
    const bookmark: ReviewBookmark = {
      id: crypto.randomUUID(),
      savedAt: Date.now(),
      text: label,
      citations: [...links.values()],
    };
    update(previous => {
      const current = previous.projects.find(p => p.id === project.id);
      if (!current || contains(current)) return previous;
      return {
        ...previous,
        projects: previous.projects.map(p =>
          p !== current
            ? p
            : {
                ...p,
                updatedAt: bookmark.savedAt,
                reviewBookmarks: [bookmark, ...(p.reviewBookmarks ?? [])],
              }
        ),
      };
    });
  }
  return (
    <button type="button" className="o-btn" disabled={!!saved} onClick={save}>
      {saved ? 'Saved in My work' : 'Save to My work'}
    </button>
  );
}

type Entry = {
  id: string;
  text: string;
  time: number;
  citations: CaseBrainCitation[];
  note: boolean;
};

function Passages({
  entry,
  files,
  replaced,
  open,
}: {
  entry: Entry;
  files: Map<string, LibraryFile>;
  replaced: Set<string>;
  open: (file: LibraryFile, locator?: string) => void;
}) {
  const dock = useDocumentDock();
  const pages = usePagedItems(entry.citations);
  return (
    <div className="odf-passages">
      {pages.visible.map(c => {
        const file = files.get(c.sourceId);
        const changed =
          file?.sha256 && c.originalHash && file.sha256 !== c.originalHash;
        return (
          <div key={key(c)}>
            <CiteChip
              name={file?.name || c.sourceName}
              locator={c.locator}
              problem={
                !file
                  ? 'File missing'
                  : changed
                    ? 'File changed'
                    : replaced.has(c.sourceId)
                      ? 'Replaced'
                      : undefined
              }
              onOpen={
                file && !changed
                  ? trigger => {
                      if (dock)
                        dock.openDocument(
                          file,
                          c.locator,
                          c.quote
                            ? { excerpt: c.quote, label: entry.text }
                            : undefined,
                          trigger
                        );
                      else open(file, c.locator);
                    }
                  : undefined
              }
            />
            {c.quote && <blockquote>{c.quote}</blockquote>}
          </div>
        );
      })}
      <FilePager
        label="Saved sources"
        total={entry.citations.length}
        page={pages.page}
        setPage={pages.setPage}
      />
    </div>
  );
}

export function ReviewSaves({
  project,
  update,
  files,
  replaced,
  open,
  term,
}: Props & {
  files: LibraryFile[];
  replaced: Set<string>;
  open: (file: LibraryFile, locator?: string) => void;
  term: string;
}) {
  const [confirm, setConfirm] = useState<string>();
  const [expanded, setExpanded] = useState<string>();
  const fileMap = new Map(
    files.filter(f => f.projectId === project.id).map(f => [f.id, f])
  );
  const entries: Entry[] = [
    ...(project.reviewBookmarks ?? []).map(b => ({
      ...b,
      time: b.savedAt,
      note: false,
    })),
    ...(project.evidenceMarks ?? []).map(m => ({
      id: m.id,
      text: m.note || 'Marked passage',
      time: m.updatedAt,
      note: true,
      citations: [
        {
          projectId: project.id,
          sourceId: m.fileId,
          sourceName: fileMap.get(m.fileId)?.name || 'Original',
          quote: '',
          locator: m.locator,
        },
      ],
    })),
  ]
    .filter(
      e =>
        !term ||
        e.text.toLowerCase().includes(term) ||
        e.citations.some(c =>
          [c.sourceName, c.locator, c.quote].some(s =>
            s.toLowerCase().includes(term)
          )
        )
    )
    .sort((a, b) => b.time - a.time);
  const pages = usePagedItems(entries);
  if (!entries.length)
    return term ? (
      <p className="ordin-rs-quiet">No saved passages match.</p>
    ) : null;
  function remove(id: string) {
    const updatedAt = Date.now();
    update(previous => ({
      ...previous,
      projects: previous.projects.map(p =>
        p.id !== project.id
          ? p
          : {
              ...p,
              updatedAt,
              reviewBookmarks: p.reviewBookmarks?.filter(b => b.id !== id),
            }
      ),
    }));
    setConfirm(undefined);
  }
  return (
    <section className="odf-saved" aria-label="Saved items and passage notes">
      <h3 className="odf-form-title">Saved items and passage notes</h3>
      <ol>
        {pages.visible.map(entry => {
          const itemKey = (entry.note ? 'note' : 'bookmark') + entry.id;
          const shown = expanded === itemKey;
          return (
            <li key={itemKey}>
              <button
                type="button"
                aria-expanded={shown}
                onClick={() => {
                  setExpanded(shown ? undefined : itemKey);
                  setConfirm(undefined);
                }}
              >
                <span>{entry.text}</span>
                <small>
                  {entry.note
                    ? 'Passage note'
                    : entry.citations.length === 1
                      ? '1 source'
                      : entry.citations.length + ' sources'}
                </small>
              </button>
              {shown && (
                <>
                  <Passages
                    entry={entry}
                    files={fileMap}
                    replaced={replaced}
                    open={open}
                  />
                  {!entry.note &&
                    (confirm === entry.id ? (
                      <div className="ordin-defense-actions">
                        Remove this saved item? The originals stay in Files.
                        <button
                          type="button"
                          className="o-btn"
                          onClick={() => remove(entry.id)}
                        >
                          Remove
                        </button>
                        <button
                          type="button"
                          className="o-btn"
                          onClick={() => setConfirm(undefined)}
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="ok-link"
                        onClick={() => setConfirm(entry.id)}
                      >
                        Remove from My work
                      </button>
                    ))}
                </>
              )}
            </li>
          );
        })}
      </ol>
      <FilePager
        label="Saved items"
        total={entries.length}
        page={pages.page}
        setPage={pages.setPage}
      />
    </section>
  );
}
