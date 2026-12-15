import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import type { CompanionPhoneActivity } from '../../shared/ordin-companion';
import { atomicWriteTextDurable } from '../workspace-store';
import { readLegacyCompanionPhoneActivity } from './legacy-activity';

/**
 * Durable, privacy-safe journal of successful phone-initiated case changes.
 * Entries are written only after the underlying mutation or run succeeds. The
 * journal intentionally stores labels, entity ids and counts, never request
 * bodies, message text, document text, notes, tokens, paths, or run payloads.
 */

const maxActivityEntries = 500;
const activityError = 'Companion phone activity records are unavailable.';
const activityKinds = new Set<CompanionPhoneActivity['kind']>([
  'matter-created',
  'matter-updated',
  'thread-created',
  'thread-updated',
  'thread-deleted',
  'files-updated',
  'capture-uploaded',
  'review-updated',
  'review-created',
  'finding-updated',
  'draft-updated',
  'plea-offer-updated',
  'redacted-pdf-artifact-created',
  'evidence-process-completed',
  'chat-message-completed',
  'binder-action-completed',
  'workflow-run-completed',
  'research-run-completed',
  'workspace-updated',
]);

export type NewCompanionPhoneActivity = Omit<
  CompanionPhoneActivity,
  'id' | 'occurredAt'
> & {
  id?: string;
  occurredAt?: number;
};
type StoreFile = {
  version: 1;
  entries: CompanionPhoneActivity[];
};

function text(value: unknown, max: number) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    !/[\r\n]/.test(value)
  );
}
function optionalText(value: unknown, max: number) {
  return value === undefined || text(value, max);
}
function optionalId(value: unknown) {
  return value === undefined || text(value, 128);
}
function validActivity(value: unknown): value is CompanionPhoneActivity {
  const row = value as CompanionPhoneActivity;
  return (
    !!row &&
    typeof row === 'object' &&
    text(row.id, 180) &&
    text(row.deviceId, 128) &&
    text(row.deviceName, 120) &&
    Number.isFinite(row.occurredAt) &&
    activityKinds.has(row.kind) &&
    text(row.action, 120) &&
    optionalText(row.subject, 240) &&
    optionalText(row.detail, 240) &&
    optionalId(row.projectId) &&
    optionalText(row.projectName, 240) &&
    optionalId(row.threadId) &&
    optionalId(row.reviewId) &&
    optionalId(row.findingId) &&
    optionalId(row.fileId) &&
    optionalId(row.offerId) &&
    optionalId(row.exhibitId) &&
    optionalId(row.artifactId) &&
    optionalId(row.runId)
  );
}

function byRecency(
  first: CompanionPhoneActivity,
  second: CompanionPhoneActivity
) {
  return (
    second.occurredAt - first.occurredAt || first.id.localeCompare(second.id)
  );
}

export class CompanionPhoneActivityStore {
  private entries: CompanionPhoneActivity[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  private loaded = false;
  constructor(private readonly file: string) {}

  private write(entries = this.entries) {
    const stored: StoreFile = { version: 1, entries };
    return atomicWriteTextDurable(this.file, JSON.stringify(stored));
  }
  private mutate<T>(operation: () => T | Promise<T>) {
    const next = this.queue.then(operation);
    this.queue = next.catch(() => {});
    return next;
  }
  private async load() {
    if (this.loaded) return;
    await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(this.file, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
        this.loaded = true;
        return;
      }
      throw new Error(activityError);
    }
    const row = parsed as StoreFile;
    if (
      !row ||
      typeof row !== 'object' ||
      row.version !== 1 ||
      !Array.isArray(row.entries) ||
      !row.entries.every(validActivity)
    )
      throw new Error(activityError);
    this.entries = row.entries;
    this.loaded = true;
  }
  migrateLegacy() {
    return this.mutate(async () => {
      await this.load();
      let legacy: CompanionPhoneActivity[] = [];
      try {
        legacy = (
          await readLegacyCompanionPhoneActivity(path.dirname(this.file))
        ).filter(validActivity);
      } catch (error) {
        console.error(
          'Could not migrate legacy companion phone activity',
          error
        );
        return;
      }
      const known = new Set(this.entries.map(entry => entry.id));
      const additions = legacy.filter(entry => !known.has(entry.id));
      if (!additions.length) return;
      const merged = [...additions, ...this.entries]
        .sort(byRecency)
        .slice(0, maxActivityEntries);
      try {
        await this.write(merged);
        this.entries = merged;
      } catch (error) {
        console.error(
          'Could not persist migrated companion phone activity',
          error
        );
      }
    });
  }
  record(input: NewCompanionPhoneActivity) {
    return this.mutate(async () => {
      await this.load();
      const entry: CompanionPhoneActivity = {
        ...input,
        id: input.id ?? randomUUID(),
        occurredAt: input.occurredAt ?? Date.now(),
      };
      if (!validActivity(entry))
        throw new Error('Invalid companion phone activity entry.');
      if (this.entries.some(existing => existing.id === entry.id)) return;
      const entries = [entry, ...this.entries].slice(0, maxActivityEntries);
      await this.write(entries);
      this.entries = entries;
    });
  }
  list() {
    return this.mutate(async () => {
      await this.load();
      return [...this.entries].sort(
        (first, second) =>
          second.occurredAt - first.occurredAt ||
          first.id.localeCompare(second.id)
      );
    });
  }
}

export async function readCompanionPhoneActivity(
  companionDirectory: string
): Promise<CompanionPhoneActivity[]> {
  return new CompanionPhoneActivityStore(
    path.join(companionDirectory, 'activity.json')
  ).list();
}
