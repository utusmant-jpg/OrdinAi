import { Button } from '@affine/component/ui/button';
import { usesTextIndex } from '@affine/electron/ordin-discovery';
import { type FormEvent, useEffect, useMemo, useState } from 'react';

import { unconfirmedSpeechNotice } from '../speech-lead';
import type { LibraryFile, Project, WorkspaceState } from '../workspace-state';
import { fileKind } from './file-browser';
import {
  hasIdentifierText,
  type IdentifierMatch,
  identifierMatches,
  parseIdentifier,
} from './identifier-matches';
import { plainLocator } from './source-label';

const resultLimit = 20;
type Hit = IdentifierMatch & { file: LibraryFile };
type Result = {
  exact: Hit[];
  candidate: Hit[];
  searched: number;
  failed: number;
  total: number;
  preparingImages: number;
  blockedImages: number;
};
type Request = { query: string; files: LibraryFile[] };

function IdentifierResults({
  hits,
  candidates = false,
  onOpen,
}: {
  hits: Hit[];
  candidates?: boolean;
  onOpen: (file: LibraryFile, locator: string) => void;
}) {
  const heading = candidates ? 'Possible OCR matches' : 'Exact text matches';
  return (
    <section aria-label={heading}>
      <h3>{heading}</h3>
      {candidates && (
        <p>
          These are unverified leads. Compare the OCR text with the original
          before relying on an identifier.
        </p>
      )}
      {hits.length ? (
        <ul className="ordin-identifier-hits">
          {hits.slice(0, resultLimit).map(hit => (
            <li key={JSON.stringify([hit.file.id, hit.locator, hit.text])}>
              <p>
                <strong>{hit.file.name}</strong> · {plainLocator(hit.locator)}
              </p>
              <p>
                {hit.before}
                <mark>{hit.text}</mark>
                {hit.after}
              </p>
              {hit.machineRead && !candidates && (
                <p>Exact in OCR text only. Check the original.</p>
              )}
              {hit.unconfirmedSpeech && <p>{unconfirmedSpeechNotice}</p>}
              <Button
                variant="secondary"
                onClick={() => onOpen(hit.file, hit.locator)}
              >
                {hit.unconfirmedSpeech
                  ? 'Listen to original at source'
                  : hit.machineRead
                    ? hit.file.sourceFormat === 'image'
                      ? 'Open original image'
                      : 'Open original page'
                    : 'Open source'}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p>
          {candidates ? 'No possible OCR matches.' : 'No exact text matches.'}
        </p>
      )}
      {hits.length > resultLimit && (
        <p>Showing the first {resultLimit} results in this group.</p>
      )}
    </section>
  );
}

export function IdentifierSearch({
  projectId,
  project,
  update,
  files,
  onOpen,
}: {
  projectId: string;
  project?: Project;
  update?: (change: (previous: WorkspaceState) => WorkspaceState) => void;
  files: LibraryFile[];
  onOpen: (file: LibraryFile, locator: string) => void;
}) {
  const [value, setValue] = useState('');
  const [request, setRequest] = useState<Request>();
  const [result, setResult] = useState<Result | 'failed'>();
  const [invalid, setInvalid] = useState(false);
  // Saved searches are part of the project in workspace state, so they
  // share its matter boundary, backup and lifecycle.
  const saved = useMemo(
    () => project?.savedQueries ?? [],
    [project?.savedQueries]
  );
  function saveCurrent(query: string) {
    if (!update) return;
    update(previous => ({
      ...previous,
      projects: previous.projects.map(entry =>
        entry.id === projectId
          ? {
              ...entry,
              savedQueries: [
                ...(entry.savedQueries ?? []).filter(q => q.query !== query),
                { query, savedAt: new Date().toISOString() },
              ],
            }
          : entry
      ),
    }));
  }
  function removeSaved(query: string) {
    if (!update) return;
    update(previous => ({
      ...previous,
      projects: previous.projects.map(entry =>
        entry.id === projectId
          ? {
              ...entry,
              savedQueries: (entry.savedQueries ?? []).filter(
                q => q.query !== query
              ),
            }
          : entry
      ),
    }));
  }
  function startSearch(query: string) {
    setResult(undefined);
    setRequest({ query, files });
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = parseIdentifier(value);
    setInvalid(!query);
    if (!query) return;
    startSearch(query);
  }
  function runSaved(query: string) {
    setValue(query);
    setInvalid(false);
    startSearch(query);
  }
  useEffect(() => {
    const bridge = window.ordinDiscovery;
    if (!bridge || !request) return;
    const { files, query } = request;
    let live = true;
    const search = async () => {
      const result: Result = {
        exact: [],
        candidate: [],
        searched: 0,
        failed: 0,
        total: 0,
        preparingImages: 0,
        blockedImages: 0,
      };
      for (const file of files) {
        if (!live) return;
        if (file.projectId !== projectId) continue;
        result.total++;
        if (file.imageOcr === 'pending') result.preparingImages++;
        if (file.imageOcr === 'changed' || file.imageOcr === 'unavailable') {
          result.blockedImages++;
          continue;
        }
        const indexed = usesTextIndex(file);
        if (!file.passageCount && !indexed) continue;
        try {
          if (indexed) {
            const response = await bridge.findText?.(
              projectId,
              file.id,
              query,
              'identifier'
            );
            if (!live) return;
            if (!response?.ok) {
              result.failed++;
              continue;
            }
            for (const match of response.value.matches.slice(
              0,
              resultLimit + 1 - result.exact.length
            ))
              result.exact.push({
                ...match,
                kind: 'exact',
                machineRead: false,
                file,
              });
            result.searched++;
            continue;
          }
          const response = await bridge.read(projectId, file.id);
          if (!live) return;
          if (
            !response.ok ||
            response.value.id !== file.id ||
            response.value.projectId !== projectId
          ) {
            result.failed++;
            continue;
          }
          const seen = new Set<string>();
          const kind = fileKind(file.name);
          const source =
            file.sourceFormat === 'pdf' || kind === 'PDF'
              ? 'pdf'
              : file.sourceFormat === 'image' || kind === 'Image'
                ? 'image'
                : 'other';
          let readable = false;
          for (const passage of response.value.passages) {
            if (!readable && !hasIdentifierText(passage, source)) continue;
            readable = true;
            for (const match of identifierMatches(passage, query, source)) {
              const hits = result[match.kind];
              if (hits.length > resultLimit) continue;
              const key = JSON.stringify([match.locator, match.text]);
              if (seen.has(key)) continue;
              seen.add(key);
              hits.push({ ...match, file });
            }
          }
          if (readable) result.searched++;
        } catch {
          result.failed++;
        }
      }
      if (live) setResult(result);
    };
    search().catch(() => {
      if (live) setResult('failed');
    });
    return () => {
      live = false;
    };
  }, [projectId, request]);
  useEffect(() => {
    setRequest(undefined);
    setResult(undefined);
    setInvalid(false);
    setValue('');
  }, [projectId]);
  const busy = !!request && !result;
  return (
    <section
      className="ordin-identifier-search"
      aria-label="Search exhibit identifiers"
    >
      <p>
        Look for an exact phone number, licence plate, badge number, case number
        or name in everything Ordin read in this case.
      </p>
      <form onSubmit={submit}>
        <label>
          Number, plate or ID
          <input
            value={value}
            onChange={event => {
              setValue(event.currentTarget.value);
              setRequest(undefined);
              setResult(undefined);
              setInvalid(false);
            }}
            aria-invalid={invalid}
          />
        </label>
        <Button type="submit" variant="secondary" disabled={busy}>
          Search the files
        </Button>
        {busy && (
          <Button
            type="button"
            variant="plain"
            onClick={() => setRequest(undefined)}
          >
            Cancel search
          </Button>
        )}
      </form>
      {request?.query &&
        !busy &&
        !saved.some(entry => entry.query === request.query) && (
          <Button
            type="button"
            variant="plain"
            onClick={() => saveCurrent(request.query)}
          >
            Save this search for this case
          </Button>
        )}
      {saved.length > 0 && (
        <section aria-label="Saved searches">
          <h4>Saved searches</h4>
          <p>
            A saved search looks for the same words again in this case’s files,
            including files added later. A match means the words appear, not
            that a person is identified.
          </p>
          <ul>
            {saved.map(entry => (
              <li key={entry.query}>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => runSaved(entry.query)}
                >
                  {entry.query}
                </Button>{' '}
                <Button
                  type="button"
                  variant="plain"
                  aria-label={`Remove saved search ${entry.query}`}
                  onClick={() => removeSaved(entry.query)}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {invalid && (
        <p role="alert">
          Enter one number or ID of up to 64 characters. Use letters and digits;
          spaces, hyphens, periods, slashes or underscores may join them.
        </p>
      )}
      {busy && <p role="status">Searching the files…</p>}
      {result === 'failed' ? (
        <p role="alert">Could not search saved passages. Try again.</p>
      ) : (
        result && (
          <>
            <p role="status">
              Searched saved passages in {result.searched} of {result.total}{' '}
              project files.
              {result.failed > 0 &&
                ` Could not read ${result.failed} indexed ${result.failed === 1 ? 'file' : 'files'}.`}{' '}
              {result.preparingImages > 0 &&
                ' Some image text was still being prepared. Search again after OCR finishes.'}
              {result.blockedImages > 0 &&
                ' Images with changed or unavailable originals were not searched.'}{' '}
              Pages and images without saved text were not searched.
            </p>
            {result.searched > 0 ? (
              <>
                <IdentifierResults hits={result.exact} onOpen={onOpen} />
                <IdentifierResults
                  hits={result.candidate}
                  candidates
                  onOpen={onOpen}
                />
              </>
            ) : (
              <p>
                {result.total === 0
                  ? 'Add a file to this case to search it.'
                  : 'No files could be searched. Open a file to check its status or reconnect its original, then search again.'}
              </p>
            )}
          </>
        )
      )}
    </section>
  );
}
