import type {
  DiscoveryFile,
  DiscoveryPassage,
  DiscoveryResult,
} from '@affine/electron/ordin-discovery';
import type { EvidenceRequest } from '@affine/electron/ordin-evidence';
import type {
  FileReading,
  FileReadingBridge,
} from '@affine/electron/ordin-file-reading';
import {
  recordingCoverageLocator,
  recordingInspectionErrorLocator,
  recordingKind,
} from '@affine/electron/ordin-recordings';

import { isUnconfirmedSpeech } from '../speech-lead';
import type { CaseCitation } from '../workspace-state';
import type { AgentTool, ToolOutcome } from './case-agent';
import {
  type CaseSelection,
  citationHash,
  citationOrigin,
  fullySearchable,
  locatorInterval,
  retrieveCaseSources,
  wantsBroadCaseAnswer,
} from './case-retrieval';

type Content = {
  id: string;
  sha256?: string;
  projectId: string;
  name: string;
  passages: DiscoveryPassage[];
};
function sameOriginal(file: DiscoveryFile, doc: Content) {
  return (
    doc.id === file.id &&
    doc.projectId === file.projectId &&
    (!file.sha256 || !doc.sha256 || file.sha256 === doc.sha256)
  );
}
type Reader = (
  projectId: string,
  fileId: string
) => Promise<DiscoveryResult<Content>>;

/**
 * The part of `window.ordinCaseBrain` the chat uses. The digest is a plain
 * overview whose [n] markers refer to citations[n - 1]; an older Result-shaped
 * reply is accepted as well.
 */
export type CaseBrainDigestSource = {
  digest(projectId: string, question?: string): Promise<unknown>;
};
export function caseBrainBridge(): CaseBrainDigestSource | undefined {
  const bridge = (
    window as unknown as { ordinCaseBrain?: Partial<CaseBrainDigestSource> }
  ).ordinCaseBrain;
  return typeof bridge?.digest === 'function'
    ? (bridge as CaseBrainDigestSource)
    : undefined;
}
function digestValue(value: unknown) {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const inner =
    record.ok === true && record.value && typeof record.value === 'object'
      ? (record.value as Record<string, unknown>)
      : record.ok === false
        ? undefined
        : record;
  if (!inner || typeof inner.text !== 'string') return undefined;
  return {
    text: inner.text,
    citations: Array.isArray(inner.citations) ? inner.citations : [],
  };
}

export type InspectRequest = {
  mode: EvidenceRequest['mode'];
  start?: number;
  seconds?: number;
  page?: number;
};

const READ_LIMIT = 12000;
/** Files read in one read_each_file call, and how many at once. */
const READ_BUDGET_MS = 45000;
const READ_EACH_TOGETHER = 5;
function kindMatches(kind: ReturnType<typeof fileKind>, wanted: string) {
  switch (wanted) {
    case 'video':
      return kind === 'video';
    case 'audio':
      return kind === 'audio';
    case 'recording':
      return kind === 'video' || kind === 'audio';
    case 'document':
      return kind === 'pdf' || kind === 'document';
    case 'photo':
      return kind === 'photo';
    default:
      return true;
  }
}
function kindNoun(wanted: string) {
  return (
    {
      video: 'videos',
      audio: 'audio files',
      recording: 'recordings',
      document: 'documents',
      photo: 'photos',
    }[wanted] ?? 'files'
  );
}
const PASSAGE_LIMIT = 6000;
export const AGENT_INSPECTION_LIMIT = 4;

/** "BWC_Officer-2_2024.mp4" → "BWC Officer 2 2024", for progress lines. */
export function friendlyName(name: string) {
  const plain = name
    .replace(/\.[a-z0-9]{1,5}$/i, '')
    .replace(/[_.]+/g, ' ')
    .replace(/\s*-\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > 60 ? plain.slice(0, 57).trimEnd() + '…' : plain || name;
}
export function clock(seconds: number) {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h
    ? h + ':' + String(m).padStart(2, '0') + ':' + s
    : String(m).padStart(2, '0') + ':' + s;
}
export function fileKind(name: string) {
  const kind = recordingKind(name);
  if (kind) return kind;
  if (/\.(?:png|jpe?g|webp|tif?f|bmp|gif|heic)$/i.test(name)) return 'photo';
  if (/\.pdf$/i.test(name)) return 'pdf';
  return 'document';
}
export const diagnostic = (passage: DiscoveryPassage) =>
  passage.locator === recordingCoverageLocator ||
  passage.locator === recordingInspectionErrorLocator;
function text(value: unknown, max = 300) {
  return typeof value === 'string' && value.trim()
    ? value.trim().slice(0, max)
    : undefined;
}
function number(value: unknown) {
  const parsed =
    typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed)
    ? parsed
    : undefined;
}
function pageOf(locator: string) {
  const match = /\bpage\s+(\d{1,5})\b/i.exec(locator);
  return match ? Number(match[1]) : undefined;
}
export function citation(
  file: Pick<DiscoveryFile, 'id' | 'name' | 'projectId' | 'sha256'>,
  passage: DiscoveryPassage,
  slice?: { start: number; end: number }
): CaseCitation {
  const whole =
    !slice || (slice.start === 0 && slice.end >= passage.text.length);
  const body = whole
    ? passage.text
    : passage.text.slice(slice.start, slice.end);
  return {
    sourceId: file.id,
    sourceName: file.name,
    projectId: file.projectId,
    locator: whole
      ? passage.locator
      : passage.locator +
        ', characters ' +
        (slice.start + 1) +
        '–' +
        (slice.start + body.length),
    text: body.split('').join(''),
    ...citationOrigin(passage, file),
    ...(passage.visualRegion ? { visualRegion: passage.visualRegion } : {}),
    ...(isUnconfirmedSpeech(passage)
      ? { unconfirmedSpeech: true as const }
      : {}),
  };
}

/**
 * Pick the passages of one file that `read_source` should return: the
 * passage at a locator, the pages asked for, or the recording range, with a
 * neighbor on each side for context.
 */
export function selectPassages(
  passages: DiscoveryPassage[],
  request: { locator?: string; page?: number; start?: number; end?: number }
) {
  const indexed = passages.map((passage, index) => ({ passage, index }));
  let chosen: number[] = [];
  let context = 1;
  const locator = request.locator?.replace(/,\s*characters\s+[\d–-]+$/i, '');
  if (locator) {
    const lower = locator.toLowerCase();
    chosen = indexed
      .filter(({ passage }) => passage.locator.toLowerCase() === lower)
      .map(({ index }) => index);
    if (!chosen.length)
      chosen = indexed
        .filter(({ passage }) => {
          const value = passage.locator.toLowerCase();
          return value.startsWith(lower) || lower.startsWith(value);
        })
        .map(({ index }) => index);
    if (!chosen.length) {
      const interval = locatorInterval(locator);
      if (interval && request.start === undefined) {
        request = {
          ...request,
          start: Math.max(0, interval.start - 15),
          end: interval.end + 15,
        };
      }
      const page = pageOf(locator);
      if (page && request.page === undefined) request = { ...request, page };
    }
  }
  if (!chosen.length && request.page !== undefined) {
    chosen = indexed
      .filter(({ passage }) => pageOf(passage.locator) === request.page)
      .map(({ index }) => index);
    context = 0;
  }
  if (!chosen.length && request.start !== undefined) {
    const start = request.start;
    const end = Math.max(start, request.end ?? start + 60);
    chosen = indexed
      .filter(({ passage }) => {
        const interval = locatorInterval(passage.locator);
        return interval && interval.end >= start && interval.start <= end;
      })
      .map(({ index }) => index);
    context = 0;
  }
  if (!chosen.length) return [];
  const wanted = new Set<number>();
  for (const index of chosen)
    for (let i = index - context; i <= index + context; i++)
      if (i >= 0 && i < passages.length) wanted.add(i);
  return [...wanted].sort((a, b) => a - b);
}

/**
 * The case tools the chat model may use for one answer. All of them run on
 * this device and stay inside the files counsel chose for the message.
 */
export function createCaseTools(deps: {
  scope: CaseSelection;
  list: (
    projectId: string
  ) => Promise<
    { ok: true; value: DiscoveryFile[] } | { ok: false; error: string }
  >;
  read: Reader;
  readForQuery?: (
    projectId: string,
    fileId: string,
    terms: string[],
    exact?: string[]
  ) => ReturnType<Reader>;
  signal?: AbortSignal;
  isActive: () => boolean;
  /** Present when cloud processing is allowed and the matter is approved. */
  inspect?: {
    modes: (fileName: string) => Set<EvidenceRequest['mode']>;
    run: (
      file: Pick<CaseCitation, 'sourceId' | 'sourceName' | 'projectId'>,
      request: InspectRequest
    ) => Promise<CaseCitation[] | string>;
  };
  caseBrain?: CaseBrainDigestSource;
  /** Present when the matter's files may be read by the cloud model. */
  fileReading?: FileReadingBridge;
  /**
   * Show a file in the side pane: a recording playing from `seconds`, or a
   * PDF at `page`. Returns false when the file cannot be shown here.
   */
  open?: (
    file: DiscoveryFile,
    at: { seconds?: number; page?: number }
  ) => boolean;
}): AgentTool[] {
  const { scope } = deps;
  let catalog: Promise<DiscoveryFile[]> | undefined;
  const files = () =>
    (catalog ??= deps
      .list(scope.projectId)
      .then(result =>
        result.ok
          ? result.value.filter(
              file =>
                file.projectId === scope.projectId &&
                (scope.wholeCase || scope.fileIds.includes(file.id))
            )
          : []
      ));
  async function resolve(value: unknown) {
    const wanted = text(value, 400);
    if (!wanted) return undefined;
    const all = await files();
    const lower = wanted.toLowerCase();
    const stem = (name: string) => name.toLowerCase().replace(/\.[^.]+$/, '');
    return (
      all.find(file => file.id === wanted) ??
      all.find(file => file.name.toLowerCase() === lower) ??
      all.find(file => stem(file.name) === stem(wanted))
    );
  }
  const missing: ToolOutcome = {
    note: 'No file with that ID is in the files chosen for this question. Use list_case_files to see them.',
  };
  let inspections = 0;
  const tools: AgentTool[] = [
    {
      name: 'search_case',
      async run(args, say) {
        const query = text(args.query);
        if (!query) return { note: 'Give a few words to search for.' };
        say('Looking through the case for “' + query.slice(0, 60) + '”…');
        const requested: unknown[] = Array.isArray(args.fileIds)
          ? args.fileIds.slice(0, 40)
          : [];
        const ids: string[] = [];
        for (const id of requested) {
          const file = await resolve(id);
          if (file) ids.push(file.id);
        }
        const passages = await retrieveCaseSources({
          scope: ids.length
            ? { projectId: scope.projectId, fileIds: [...new Set(ids)] }
            : scope,
          question: query,
          read: deps.read,
          readForQuery: deps.readForQuery,
          list: deps.list,
          isActive: deps.isActive,
          activity: () => {},
          excerptLimit: wantsBroadCaseAnswer(query) ? 16 : 10,
        });
        return passages.length
          ? { passages }
          : {
              note: 'Nothing in the searchable text matched. Try other words.',
            };
      },
    },
    {
      name: 'read_source',
      async run(args, say) {
        const file = await resolve(args.fileId);
        if (!file) return missing;
        const request = {
          locator: text(args.locator),
          page: number(args.page),
          start: number(args.start),
          end: number(args.end),
        };
        say(
          'Reading ' +
            friendlyName(file.name) +
            (request.page !== undefined
              ? ', page ' + request.page
              : request.start !== undefined
                ? ' at ' + clock(request.start)
                : '') +
            '…'
        );
        const loaded = await deps.read(scope.projectId, file.id);
        if (!loaded.ok || !sameOriginal(file, loaded.value))
          return { note: 'That file could not be read right now.' };
        const passages = loaded.value.passages.filter(
          passage => !diagnostic(passage)
        );
        if (!passages.length)
          return {
            note: 'This file has no prepared text yet. inspect_original may be able to look at it.',
          };
        const indexes = selectPassages(passages, request);
        const result: CaseCitation[] = [];
        let used = 0;
        for (const index of indexes.length ? indexes : [0, 1, 2]) {
          const passage = passages[index];
          if (!passage || used >= READ_LIMIT) break;
          const room = Math.min(PASSAGE_LIMIT, READ_LIMIT - used);
          result.push(
            citation(
              { ...file, sha256: loaded.value.sha256 ?? file.sha256 },
              passage,
              passage.text.length > room ? { start: 0, end: room } : undefined
            )
          );
          used += Math.min(room, passage.text.length);
        }
        return {
          passages: result,
          ...(indexes.length
            ? {}
            : {
                note: 'That location was not found; these are the first passages of the file.',
              }),
        };
      },
    },
    {
      name: 'list_case_files',
      async run(args, say) {
        say('Checking which files are in the case…');
        const kind = text(args.kind, 20) ?? 'all';
        const all = await files();
        const matches = all.filter(file => {
          const value = fileKind(file.name);
          return kind === 'recordings'
            ? value === 'video' || value === 'audio'
            : kind === 'videos'
              ? value === 'video'
              : kind === 'audio'
                ? value === 'audio'
                : kind === 'photos'
                  ? value === 'photo'
                  : kind === 'documents'
                    ? value === 'pdf' || value === 'document'
                    : true;
        });
        const rows: string[] = [];
        let length = 0;
        for (const file of matches) {
          const pdf = file.pdfCoverage;
          const row = [
            file.id,
            file.name,
            fileKind(file.name),
            fullySearchable(file)
              ? 'searchable'
              : file.sourceStatus === 'partial'
                ? 'partly prepared'
                : 'not searchable yet',
            file.passageCount + ' passages',
            ...(pdf?.pages ? [pdf.pages + ' pages'] : []),
          ].join(' | ');
          if (length + row.length > 14000) break;
          rows.push(row);
          length += row.length + 1;
        }
        return {
          data: {
            files: rows.join('\n'),
            columns: 'fileId | name | kind | preparation | passages | pages',
            total: matches.length,
            ...(rows.length < matches.length ? { shown: rows.length } : {}),
          },
        };
      },
    },
  ];
  if (deps.inspect) {
    const inspect = deps.inspect;
    tools.push({
      name: 'inspect_original',
      async run(args, say) {
        const file = await resolve(args.fileId);
        if (!file) return missing;
        const mode = text(args.mode, 20) as EvidenceRequest['mode'] | undefined;
        if (
          !mode ||
          !['audio', 'frame', 'image', 'pdf-page'].includes(mode) ||
          !inspect.modes(file.name).has(mode)
        )
          return {
            note: 'That kind of look at this original is not available right now.',
          };
        if (inspections >= AGENT_INSPECTION_LIMIT)
          return {
            note: 'The limit of looks at originals for one question was reached.',
          };
        const start = Math.max(0, Math.floor(number(args.start) ?? 0));
        const request: InspectRequest =
          mode === 'audio'
            ? {
                mode,
                start,
                seconds: Math.min(
                  60,
                  Math.max(1, Math.floor(number(args.seconds) ?? 20))
                ),
              }
            : mode === 'frame'
              ? { mode, start }
              : mode === 'pdf-page'
                ? {
                    mode,
                    page: Math.max(1, Math.floor(number(args.page) ?? 1)),
                  }
                : { mode };
        const name = friendlyName(file.name);
        say(
          mode === 'audio'
            ? 'Re-listening to ' + name + ' at ' + clock(start) + '…'
            : mode === 'frame'
              ? 'Re-watching ' + name + ' at ' + clock(start) + '…'
              : mode === 'pdf-page'
                ? 'Re-reading page ' + request.page + ' of ' + name + '…'
                : 'Looking at ' + name + '…'
        );
        inspections++;
        const found = await inspect.run(
          {
            sourceId: file.id,
            sourceName: file.name,
            projectId: scope.projectId,
          },
          request
        );
        if (typeof found === 'string') return { note: found };
        const checked = found.filter(
          source =>
            source.sourceId === file.id &&
            source.projectId === scope.projectId &&
            (!source.sourceSha256 ||
              !file.sha256 ||
              source.sourceSha256 === file.sha256)
        );
        return checked.length
          ? {
              passages: checked.map(source => ({
                ...source,
                ...citationHash(file.sha256),
              })),
              note: 'Machine observation of the original for this answer.',
            }
          : { note: 'Looking again did not produce anything new.' };
      },
    });
  }
  if (deps.open) {
    const open = deps.open;
    tools.push({
      name: 'open_source',
      async run(args, say) {
        // Counsel may ask to see any file of the matter, not only the ones
        // chosen for this question.
        let file = await resolve(args.fileId);
        if (!file) {
          const wanted = text(args.fileId, 400);
          const listed = await deps.list(scope.projectId);
          const lower = wanted?.toLowerCase();
          file = listed.ok
            ? listed.value.find(
                item =>
                  item.projectId === scope.projectId &&
                  (item.id === wanted || item.name.toLowerCase() === lower)
              )
            : undefined;
        }
        if (!file) return missing;
        const locator = text(args.locator);
        const kind = fileKind(file.name);
        const recording = kind === 'video' || kind === 'audio';
        const seconds = recording
          ? Math.max(
              0,
              number(args.start) ??
                (locator ? locatorInterval(locator)?.start : undefined) ??
                0
            )
          : undefined;
        const page =
          kind === 'pdf'
            ? Math.max(
                1,
                Math.floor(
                  number(args.page) ?? (locator ? pageOf(locator) : 1) ?? 1
                )
              )
            : undefined;
        const name = friendlyName(file.name);
        say(
          recording
            ? 'Opening ' + name + ' at ' + clock(seconds ?? 0) + '…'
            : page !== undefined
              ? 'Opening page ' + page + ' of ' + name + '…'
              : 'Opening ' + name + '…'
        );
        if (!open(file, { seconds, page }))
          return {
            note:
              'The original of ' +
              file.name +
              ' could not be shown in the side pane here. Tell counsel to open it from Files; its original may need restoring.',
          };
        // The indexed passages at that point, so the reply can cite them.
        let passages: CaseCitation[] = [];
        if (recording || page !== undefined) {
          const loaded = await deps.read(scope.projectId, file.id);
          if (loaded.ok && sameOriginal(file, loaded.value)) {
            const indexed = loaded.value.passages.filter(p => !diagnostic(p));
            const at = seconds ?? 0;
            const owner = {
              ...file,
              sha256: loaded.value.sha256 ?? file.sha256,
            };
            passages = selectPassages(
              indexed,
              recording
                ? { start: Math.max(0, at - 5), end: at + 25 }
                : { page }
            )
              .slice(0, 8)
              .map(index => citation(owner, indexed[index]));
          }
        }
        return {
          note:
            'Shown to counsel in the side pane: ' +
            file.name +
            (recording
              ? ', playing from ' + clock(seconds ?? 0)
              : page !== undefined
                ? ', page ' + page
                : '') +
            '. Tell counsel in one line what is shown.',
          ...(passages.length ? { passages } : {}),
        };
      },
    });
  }
  if (deps.fileReading) {
    const bridge = deps.fileReading;
    const attempted = new Set<string>();
    let deadline = 0;
    tools.push({
      name: 'read_each_file',
      async run(args, say) {
        const all = (await files()).filter(file => file.sourceStatus);
        const ids = Array.isArray(args.fileIds)
          ? args.fileIds.filter(
              (id): id is string => typeof id === 'string' && !!id
            )
          : [];
        const kind = text(args.kind, 20)?.toLowerCase() ?? 'all';
        const wanted = ids.length
          ? all.filter(file => ids.includes(file.id))
          : all.filter(file => kindMatches(fileKind(file.name), kind));
        // In the order counsel sees them: "Clip 2" before "Clip 10".
        const chosen = wanted
          .sort((a, b) =>
            a.name.localeCompare(b.name, undefined, { numeric: true })
          )
          .filter(file => !attempted.has(file.id));
        if (!chosen.length)
          return {
            note: wanted.length
              ? 'These files were already attempted. Use previous results and disclose gaps.'
              : 'No files of that kind are in this matter.',
          };
        const noun = chosen.length === 1 ? 'file' : kindNoun(kind);
        say(
          chosen.length === 1
            ? 'Reviewing ' + friendlyName(chosen[0].name) + '…'
            : 'Reviewing ' + chosen.length + ' ' + noun + '…'
        );
        const results: (FileReading | string)[] = [];
        const running = new Map<string, string>();
        let next = 0,
          done = 0,
          failed = 0,
          cached = 0;
        deadline ||= Date.now() + READ_BUDGET_MS;
        let ended = false;
        let finish!: () => void;
        const stopped = new Promise<undefined>(resolve => {
          finish = () => resolve(undefined);
        });
        const stop = () => {
          if (ended) return;
          ended = true;
          for (const id of running.keys())
            void Promise.resolve(bridge.cancel(id)).catch(() => {});
          finish();
        };
        deps.signal?.addEventListener('abort', stop, { once: true });
        const timeout = setTimeout(stop, Math.max(0, deadline - Date.now()));
        const check = setInterval(() => {
          if (!deps.isActive()) stop();
        }, 200);
        const worker = async () => {
          while (
            next < chosen.length &&
            !ended &&
            deps.isActive() &&
            !deps.signal?.aborted &&
            Date.now() < deadline
          ) {
            const index = next++;
            const file = chosen[index];
            attempted.add(file.id);
            const id = crypto.randomUUID();
            running.set(id, file.name);
            const result = await Promise.race([
              bridge.read(scope.projectId, file.id, id).catch(() => ({
                ok: false as const,
                error: 'Could not read.',
              })),
              stopped,
            ]);
            running.delete(id);
            if (!result || ended || !deps.isActive()) return;
            results[index] = result.ok ? result.value : result.error;
            if (
              result.ok &&
              !result.value.empty &&
              (result.value.summary || result.value.points.length)
            ) {
              done++;
              if (result.value.kept) cached++;
            } else failed++;
            const waiting = running.values().next().value;
            say(
              'Read ' +
                done +
                ' of ' +
                chosen.length +
                ' ' +
                noun +
                (cached ? ' · ' + cached + ' saved' : '') +
                (failed ? ' · ' + failed + ' unavailable' : '') +
                (waiting ? ' · Waiting for ' + friendlyName(waiting) : '')
            );
          }
        };
        try {
          await Promise.all(
            Array.from(
              { length: Math.min(READ_EACH_TOGETHER, chosen.length) },
              worker
            )
          );
        } finally {
          clearTimeout(timeout);
          clearInterval(check);
          deps.signal?.removeEventListener('abort', stop);
          stop();
        }
        if (!deps.isActive() || deps.signal?.aborted)
          return { note: 'Reading stopped.' };
        const coverage =
          done +
          ' of ' +
          chosen.length +
          ' files reviewed, ' +
          failed +
          ' unavailable, ' +
          (chosen.length - done - failed) +
          ' unfinished. ' +
          (done < chosen.length
            ? 'State these gaps. Do not claim full coverage.'
            : '');
        // Keep the whole report within one tool result: fewer moments per
        // file when there are many files.
        const perFile = Math.max(
          3,
          Math.min(12, Math.floor(160 / chosen.length))
        );
        const passages: CaseCitation[] = [];
        const lines: string[] = [coverage];
        chosen.forEach((file, index) => {
          const reading = results[index];
          lines.push('File ' + (index + 1) + ': ' + file.name);
          if (typeof reading === 'string' || !reading)
            lines.push('Could not be read: ' + (reading || 'stopped') + '.');
          else if (
            reading.empty ||
            (!reading.summary && !reading.points.length)
          )
            lines.push('No text has been prepared from this file yet.');
          else {
            if (reading.summary) lines.push(reading.summary);
            for (const point of reading.points.length <= perFile
              ? reading.points
              : Array.from(
                  { length: perFile },
                  (_, n) =>
                    reading.points[
                      Math.round(
                        (n * (reading.points.length - 1)) / (perFile - 1)
                      )
                    ]
                )) {
              const marks = point.citations.slice(0, 2).map(cite => {
                passages.push({
                  sourceId: file.id,
                  sourceName: file.name,
                  projectId: scope.projectId,
                  ...citationHash(file.sha256),
                  locator: cite.locator,
                  text: cite.quote,
                });
                return '[#' + passages.length + ']';
              });
              lines.push(
                '- ' +
                  (point.when ? point.when + ': ' : '') +
                  point.text +
                  ' ' +
                  marks.join(' ')
              );
            }
            if (reading.points.length > perFile)
              lines.push(
                '(' +
                  (reading.points.length - perFile) +
                  ' more moments in this file; use read_source or search_case for them.)'
              );
          }
          lines.push('');
        });
        return {
          passages,
          citedText: { key: 'files', text: lines.join('\n') },
          note: coverage,
          limit: 120000,
        };
      },
    });
  }
  if (deps.caseBrain) {
    const brain = deps.caseBrain;
    tools.push({
      name: 'case_brain',
      async run(args, say) {
        say('Reviewing the case overview…');
        const digest = digestValue(
          await brain.digest(scope.projectId, text(args.question, 2000))
        );
        if (!digest || !digest.text.trim())
          return { note: 'The case overview is not available right now.' };
        const all = await files();
        const known = new Map(all.map(file => [file.id, file]));
        const passages: CaseCitation[] = [];
        // Digest marker [n] → position in `passages`, for S references.
        const position = new Map<number, number>();
        for (const [index, raw] of digest.citations.entries()) {
          if (!raw || typeof raw !== 'object') continue;
          const item = raw as Record<string, unknown>;
          const id = text(item.sourceId ?? item.fileId, 400);
          const file = id ? known.get(id) : undefined;
          const body = text(item.text ?? item.quote, PASSAGE_LIMIT);
          const locator = text(item.locator, 400);
          if (!file || !body || !locator) continue;
          position.set(index + 1, passages.length + 1);
          passages.push({
            sourceId: file.id,
            sourceName: file.name,
            projectId: scope.projectId,
            ...citationHash(file.sha256),
            locator,
            text: body,
            ...(isUnconfirmedSpeech({ locator, text: body })
              ? { unconfirmedSpeech: true as const }
              : {}),
          });
          if (passages.length >= 30) break;
        }
        return {
          passages,
          citedText: {
            key: 'overview',
            text: digest.text
              .slice(0, 8000)
              .replace(/\[(\d{1,3})\]/g, (_match, n: string) => {
                const at = position.get(Number(n));
                return at ? '[#' + at + ']' : '';
              }),
          },
        };
      },
    });
  }
  return tools;
}
