import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { CaseBrainCitation } from '../../shared/ordin-case-brain';
import type { DiscoveryPassage } from '../../shared/ordin-discovery';
import type { FileReading } from '../../shared/ordin-file-reading';
import { FILE_READ_PART_CHARACTERS } from '../../shared/ordin-pricing';
import {
  type CaseBrainModelRequest,
  parseModelJson,
  quoteInPassage,
} from './case-brain';

/**
 * Reads one discovery file on its own for a question about every video,
 * recording or report: the file's saved text (transcript, frame notes, page
 * text) goes to the chosen model, which returns a short summary and what
 * happens in order. Each point keeps only citations whose quote is found in
 * the cited passage. A reading is kept per file version and model, so the
 * next question about the same files reads nothing again.
 */
export type FileReadingDeps = {
  read(
    projectId: string,
    fileId: string
  ): Promise<{ name?: string; passages: DiscoveryPassage[] }>;
  /** The matter's discovery directory. */
  directory(projectId: string): string;
  complete(
    request: CaseBrainModelRequest,
    signal: AbortSignal,
    projectId: string,
    model: string
  ): Promise<string>;
  now?(): number;
};
export type FileVersion = {
  id: string;
  name: string;
  updatedAt: number;
  passageCount?: number;
};

const storeName = 'file-readings.json';
const maxPoints = 40;

const system = [
  'You read one discovery file for criminal defense counsel and report what it contains.',
  'Use only the passages given. Do not speculate, infer guilt or intent, or identify people from images.',
  'Passages are numbered [P1], [P2] and so on, each with its place in the file (a time in a recording, a page in a document).',
  'Return JSON only: {"summary":"two to four sentences on what this file is and what happens in it","points":[{"when":"the time or page","text":"one thing that happens or is stated","cite":[{"p":"P3","quote":"exact words copied from that passage"}]}]}.',
  'Give the points in the order they occur, at most 20, and keep the ones that matter to a defense: what people say and do, times, injuries, force, searches, statements, admissions, and anything that differs from the other accounts.',
  'Every point needs at least one cite whose quote is copied exactly from the cited passage, 3 to 25 words.',
].join('\n');

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function text(value: unknown, max: number) {
  return typeof value === 'string'
    ? value.replace(/\s+/g, ' ').trim().slice(0, max)
    : '';
}
/** A file version and model: a reading under another key is read again. */
export function readingKey(file: FileVersion, model: string) {
  return [2, file.name, file.updatedAt, file.passageCount ?? 0, model].join(
    '|'
  );
}
/** Splits a file's passages into parts small enough for one request. */
export function readingParts(passages: DiscoveryPassage[]) {
  const parts: DiscoveryPassage[][] = [];
  let current: DiscoveryPassage[] = [];
  let size = 0;
  for (const passage of passages) {
    const length = passage.locator.length + passage.text.length + 12;
    if (current.length && size + length > FILE_READ_PART_CHARACTERS) {
      parts.push(current);
      current = [];
      size = 0;
    }
    current.push(passage);
    size += length;
  }
  if (current.length) parts.push(current);
  return parts;
}
function request(
  name: string,
  part: DiscoveryPassage[],
  index: number,
  total: number
): CaseBrainModelRequest {
  return {
    system,
    user: [
      'File: ' + name,
      total > 1
        ? 'Part ' + (index + 1) + ' of ' + total + ' of this file.'
        : '',
      '',
      part
        .map(
          (passage, n) =>
            '[P' + (n + 1) + '] ' + passage.locator + '\n' + passage.text
        )
        .join('\n\n'),
    ]
      .filter((line, n) => n !== 1 || line)
      .join('\n'),
  };
}

type Stored = {
  version: 1;
  checkpoints?: Record<
    string,
    {
      key: string;
      parts: Record<string, Pick<FileReading, 'summary' | 'points'>>;
    }
  >;
  files: Record<string, FileReading & { key: string }>;
};

export class FileReader {
  // One write at a time per matter, so concurrent readings do not lose
  // each other's results.
  private readonly active = new Map<
    string,
    { controller: AbortController; users: number; result: Promise<FileReading> }
  >();
  private inUse = 0;
  private readonly waiting = new Set<() => void>();
  private readonly writes = new Map<string, Promise<unknown>>();
  constructor(private readonly deps: FileReadingDeps) {}

  private file(projectId: string) {
    return path.join(this.deps.directory(projectId), storeName);
  }
  private async load(projectId: string): Promise<Stored> {
    try {
      const value = JSON.parse(await readFile(this.file(projectId), 'utf8'));
      if (
        value?.version === 1 &&
        value.files &&
        typeof value.files === 'object'
      )
        return value as Stored;
    } catch {
      /* none yet, or unreadable: read again */
    }
    return { version: 1, files: {} };
  }
  /** The kept reading of this file version by this model, if any. */
  async kept(projectId: string, file: FileVersion, model: string) {
    const stored = (await this.load(projectId)).files[file.id];
    if (!stored || stored.key !== readingKey(file, model)) return undefined;
    const { key: _key, ...reading } = stored;
    return reading as FileReading;
  }
  private async update(
    projectId: string,
    signal: AbortSignal,
    edit: (store: Stored) => void
  ) {
    const previous = this.writes.get(projectId) ?? Promise.resolve();
    const next = previous
      .catch(() => {})
      .then(async () => {
        const stored = await this.load(projectId);
        signal.throwIfAborted();
        edit(stored);
        const target = this.file(projectId);
        const temp = target + '.' + randomUUID() + '.tmp';
        try {
          await writeFile(temp, JSON.stringify(stored), {
            flag: 'wx',
            mode: 0o600,
          });
          signal.throwIfAborted();
          await rename(temp, target);
        } finally {
          await rm(temp, { force: true });
        }
      });
    this.writes.set(projectId, next);
    try {
      await next;
    } finally {
      if (this.writes.get(projectId) === next) this.writes.delete(projectId);
    }
  }

  /** Reads one file, or returns its kept reading. */
  async read(
    projectId: string,
    file: FileVersion,
    model: string,
    signal: AbortSignal
  ): Promise<FileReading> {
    signal.throwIfAborted();
    const id = JSON.stringify([projectId, file.id, readingKey(file, model)]);
    let job = this.active.get(id);
    if (!job || job.controller.signal.aborted) {
      const controller = new AbortController();
      const result = this.scheduled(
        projectId,
        file,
        model,
        controller.signal
      ).finally(() => {
        if (this.active.get(id)?.controller === controller)
          this.active.delete(id);
      });
      job = { controller, result, users: 0 };
      this.active.set(id, job);
    }
    const shared = job;
    shared.users++;
    // Cancellation belongs to one subscriber. Abort the provider only when
    // there are no other chats waiting on this exact file revision.
    return new Promise<FileReading>((resolve, reject) => {
      const detach = () => {
        signal.removeEventListener('abort', cancel);
        if (--shared.users === 0 && this.active.get(id) === shared)
          shared.controller.abort();
      };
      const cancel = () => {
        detach();
        reject(signal.reason);
      };
      signal.addEventListener('abort', cancel, { once: true });
      shared.result.then(
        value => {
          if (!signal.aborted) {
            detach();
            resolve(value);
          }
        },
        error => {
          if (!signal.aborted) {
            detach();
            reject(error);
          }
        }
      );
    });
  }

  private async scheduled(
    projectId: string,
    file: FileVersion,
    model: string,
    signal: AbortSignal
  ) {
    while (this.inUse >= 5) {
      await new Promise<void>((resolve, reject) => {
        const ready = () => {
          signal.removeEventListener('abort', cancel);
          this.waiting.delete(ready);
          resolve();
        };
        const cancel = () => {
          this.waiting.delete(ready);
          reject(signal.reason);
        };
        signal.addEventListener('abort', cancel, { once: true });
        this.waiting.add(ready);
      });
      if (signal.aborted) {
        this.waiting.values().next().value?.();
        signal.throwIfAborted();
      }
    }
    this.inUse++;
    try {
      return await this.readParts(projectId, file, model, signal);
    } finally {
      this.inUse--;
      this.waiting.values().next().value?.();
    }
  }

  private async readParts(
    projectId: string,
    file: FileVersion,
    model: string,
    signal: AbortSignal
  ): Promise<FileReading> {
    signal.throwIfAborted();
    const key = readingKey(file, model);
    const kept = await this.kept(projectId, file, model);
    signal.throwIfAborted();
    if (kept) return { ...kept, kept: true };
    const { name = file.name, passages } = await this.deps.read(
      projectId,
      file.id
    );
    signal.throwIfAborted();
    const checkpoint = (await this.load(projectId)).checkpoints?.[file.id];
    const parts = readingParts(passages.filter(p => p.text.trim()));
    const summaries: string[] = [];
    const points: FileReading['points'] = [];
    for (const [index, part] of parts.entries()) {
      signal.throwIfAborted();
      const input = request(name, part, index, parts.length);
      const hash = createHash('sha256').update(input.user).digest('hex');
      const saved = checkpoint?.key === key && checkpoint.parts[hash];
      if (saved) {
        summaries.push(saved.summary);
        points.push(...saved.points);
        continue;
      }
      const chunk: FileReading['points'] = [];
      let parsed: Record<string, unknown> | null = null;
      // An unreadable answer is asked for once more.
      for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
        signal.throwIfAborted();
        parsed = parseModelJson(
          await this.deps.complete(input, signal, projectId, model)
        );
        signal.throwIfAborted();
        if (
          !parsed ||
          !text(parsed.summary, 1200) ||
          !Array.isArray(parsed.points)
        )
          parsed = null;
      }
      if (!parsed)
        throw new Error(
          'Could not finish part ' +
            (index + 1) +
            ' of ' +
            parts.length +
            '. Retry to resume.'
        );
      const summary = text(parsed.summary, 1200);
      if (summary) summaries.push(summary);
      for (const raw of Array.isArray(parsed.points) ? parsed.points : []) {
        const point = record(raw);
        const citations: CaseBrainCitation[] = [];
        for (const rawCite of Array.isArray(point.cite)
          ? point.cite.slice(0, 3)
          : []) {
          const cite = record(rawCite);
          const n = Number(/^P?(\d+)$/i.exec(text(cite.p, 12))?.[1]);
          const passage = part[n - 1];
          const quote = text(cite.quote, 400);
          if (passage && quoteInPassage(quote, passage.text))
            citations.push({
              sourceId: file.id,
              sourceName: name,
              projectId,
              locator: passage.locator,
              quote,
            });
        }
        const said = text(point.text, 600);
        if (said && citations.length && chunk.length < maxPoints)
          chunk.push({
            ...(text(point.when, 80) ? { when: text(point.when, 80) } : {}),
            text: said,
            citations,
          });
      }
      if (Array.isArray(parsed.points) && parsed.points.length && !chunk.length)
        throw new Error('The reading had no matching quotes. Retry to resume.');
      points.push(...chunk);
      if (parts.length > 1)
        await this.update(projectId, signal, store => {
          const all = (store.checkpoints ??= {});
          if (all[file.id]?.key !== key) all[file.id] = { key, parts: {} };
          all[file.id].parts[hash] = { summary, points: chunk };
        });
    }
    signal.throwIfAborted();
    const reading: FileReading = {
      fileId: file.id,
      name,
      model,
      summary: summaries.join(' '),
      points,
      readAt: (this.deps.now ?? Date.now)(),
      ...(passages.length ? {} : { empty: true }),
    };
    if (summaries.length || !passages.length)
      await this.update(projectId, signal, store => {
        store.files[file.id] = { ...reading, key };
        if (store.checkpoints) delete store.checkpoints[file.id];
      });
    signal.throwIfAborted();
    return reading;
  }
}
