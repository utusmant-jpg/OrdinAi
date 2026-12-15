import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

import type {
  ImportedCase,
  PriorFinding,
  PriorMessage,
} from '../../shared/ordin-case';
import type {
  DiscoveryFile,
  DiscoveryPassage,
} from '../../shared/ordin-discovery';
import { validPassages } from './limits';
import type { DiscoveryStore } from './store';
type Row = Record<string, unknown>;
const row = (v: unknown): v is Row =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v.filter(row) : []);
function completeTextExtraction(file: DiscoveryFile) {
  return (
    file.sourceStatus === 'ready' &&
    (file.sourceFormat === 'text' ||
      file.sourceFormat === 'docx' ||
      file.sourceFormat === 'spreadsheet')
  );
}
const str = (v: unknown, max = 16000) =>
  typeof v === 'string' ? v.slice(0, max) : '';
const uuid = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v);
const bounded = (v: unknown, max: number) =>
  typeof v === 'string' && v.length > 0 && v.length <= max;
async function findOriginal(base: string, name: string) {
  if (
    !name ||
    name !== path.basename(name) ||
    /[<>:"/\\|?*\p{Cc}]/u.test(name) ||
    name === '.' ||
    name === '..'
  )
    return;
  for (const parent of [path.join(base, 'Discovery'), base]) {
    try {
      const filename = await realpath(path.join(parent, name));
      const relative = path.relative(base, filename);
      if (relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
        continue;
      if ((await stat(filename)).isFile()) return filename;
    } catch {
      /* An export may keep originals beside the manifest or in Discovery. */
    }
  }
  return undefined;
}
function mapFinding(
  f: Row,
  versions: Map<string, DiscoveryFile>
): PriorFinding | undefined {
  if (!uuid(f.id) || !str(f.observation)) return;
  const file = versions.get(str(f.version_id));
  const sourceState = f.source_state;
  return {
    id: f.id,
    charge: str(f.charge),
    element: str(f.element),
    observation: str(f.observation),
    correction: str(f.correction),
    witness: str(f.witness),
    nextStep: str(f.next_step),
    privateNote: f.private_note === true,
    direction:
      f.direction === 'supports'
        ? 'supports'
        : f.direction === 'undercuts'
          ? 'undermines'
          : 'unresolved',
    status:
      f.status === 'disputed' || f.status === 'confirmed'
        ? f.status
        : 'proposed',
    sourceState:
      sourceState === 'current' && !file
        ? 'unavailable'
        : sourceState === 'changed' ||
            sourceState === 'unavailable' ||
            sourceState === 'current' ||
            sourceState === 'unlinked'
          ? sourceState
          : sourceState != null
            ? 'unavailable'
            : file
              ? 'current'
              : f.version_id || f.document_id
                ? 'unavailable'
                : 'unlinked',
    fileId: file?.id,
    locator: str(f.location),
  };
}
export async function importCaseManifest(
  filename: string,
  store: DiscoveryStore
): Promise<ImportedCase> {
  if (
    typeof filename !== 'string' ||
    path.extname(filename).toLowerCase() !== '.json' ||
    (await stat(filename)).size > 40 * 1024 * 1024
  )
    throw new Error('Invalid manifest');
  const base = await realpath(path.dirname(filename));
  const data: unknown = JSON.parse(
    (await readFile(filename, 'utf8')).replace(/^\uFEFF/, '')
  );
  if (
    !row(data) ||
    data.format !== 'ordin-lawborne-case-v1' ||
    !row(data.project) ||
    !uuid(data.project.id) ||
    !bounded(data.project.name, 500) ||
    !Array.isArray(data.files) ||
    data.files.length > 1000
  )
    throw new Error('Invalid case bundle');
  const projectId = 'lawborne-' + data.project.id;
  const versions = new Map<string, DiscoveryFile>();
  const existing = await store.list(projectId);
  const skipped: string[] = [],
    files: DiscoveryFile[] = [];
  for (const source of rows(data.files)) {
    const name = str(source.name, 512),
      version = str(source.versionId, 100);
    if (
      !uuid(version) ||
      typeof source.sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/i.test(source.sha256)
    ) {
      skipped.push(name + ' — no verified original');
      continue;
    }
    const wanted = source.sha256.toLowerCase();
    try {
      let file: DiscoveryFile | undefined;
      for (const match of existing.filter(f => f.name === name)) {
        if (
          (await store.originalDigest(projectId, match.id).catch(() => '')) ===
          wanted
        ) {
          file = match;
          break;
        }
      }
      if (!file) {
        const original = await findOriginal(base, name);
        if (!original) {
          skipped.push(name + ' — missing or changed since export');
          continue;
        }
        for (const match of existing.filter(
          f => f.name === name && f.originalStorage === 'linked'
        )) {
          file = await store.relinkOriginal(
            projectId,
            match.id,
            original,
            wanted
          );
          if (file) break;
        }
        if (!file) {
          const result = await store.importVerifiedPath(
            projectId,
            original,
            wanted
          );
          file = result.files[0];
          if (!file) {
            skipped.push(...result.skipped);
            continue;
          }
          existing.push(file);
        }
      }
      // Package text for visual exhibits can include hidden PDF layers or
      // older OCR. Rebuild the index only from verified rendered originals.
      if (
        file.sourceFormat !== 'pdf' &&
        file.sourceFormat !== 'image' &&
        Array.isArray(source.passages) &&
        source.passages.length
      ) {
        const passages = source.passages as DiscoveryPassage[];
        if (validPassages(passages)) {
          const old = await store.readBase(projectId, file.id);
          const combined = new Map(old.passages.map(p => [p.locator, p]));
          for (const p of passages)
            if (!combined.has(p.locator)) combined.set(p.locator, p);
          const merged = [...combined.values()];
          if (validPassages(merged) && merged.length !== old.passages.length)
            file = await store.replacePassages(
              projectId,
              file.id,
              merged,
              source.partial !== false && !completeTextExtraction(file)
            );
          else if (!validPassages(merged))
            skipped.push(name + ' — imported passages exceed the index limit');
        } else skipped.push(name + ' — invalid exported passages');
      }
      versions.set(version, file);
      files.push(file);
    } catch {
      skipped.push(name + ' — could not verify or index this original');
    }
  }
  const findings = rows(data.findings)
    .map(f => mapFinding(f, versions))
    .filter((f): f is PriorFinding => !!f);
  const threads: ImportedCase['threads'] = [];
  for (const chat of rows(data.chats)) {
    if (!uuid(chat.id)) continue;
    const messages: PriorMessage[] = [];
    for (const [i, m] of rows(chat.messages).entries()) {
      if (
        (m.role !== 'assistant' && m.role !== 'user') ||
        typeof m.text !== 'string' ||
        !m.text.trim()
      )
        continue;
      const sources = rows(m.sources)
        .slice(0, 40)
        .flatMap(s => {
          const f = versions.get(str(s.versionId));
          return f && bounded(s.locator, 240) && bounded(s.text, 12000)
            ? [
                {
                  sourceId: f.id,
                  sourceName: f.name,
                  projectId,
                  locator: str(s.locator),
                  text: str(s.text),
                },
              ]
            : [];
        });
      messages.push({
        id: chat.id + '-' + i,
        role: m.role,
        text: m.text,
        attachments: [],
        sources,
        ...(m.displayEvidence === true
          ? { displayEvidence: true as const }
          : {}),
        ...(bounded(m.displayRequest, 1000)
          ? { displayRequest: str(m.displayRequest, 1000) }
          : {}),
        contextProjectId: projectId,
        ...(m.displayEvidence === true
          ? { displayEvidence: true as const }
          : {}),
        ...(typeof m.displayRequest === 'string' &&
        m.displayRequest.length <= 1000
          ? { displayRequest: m.displayRequest }
          : {}),
      });
    }
    threads.push({
      id: 'lawborne-' + chat.id,
      projectId,
      title: str(chat.title, 512) || 'Imported chat',
      messages,
      updatedAt:
        typeof chat.updatedAt === 'number'
          ? chat.updatedAt
          : Date.parse(str(chat.updatedAt)) || 0,
      draft: '',
      attachments: [],
    });
  }
  return {
    project: {
      id: projectId,
      name: str(data.project.name),
      updatedAt: Date.now(),
      findings,
    },
    files,
    skipped,
    threads,
  };
}
