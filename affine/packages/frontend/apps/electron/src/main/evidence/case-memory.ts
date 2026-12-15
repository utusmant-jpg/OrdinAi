import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Persistent per-matter Case Memory ("case brain"): a structured, append-merge
// JSON store that survives restarts and grows as extraction completes. Every
// entry carries its source so Case Chat can reopen the underlying evidence
// instead of trusting the memory blindly. Nothing here is ever treated as
// proof — it is an index of what has been learned and what remains weak.
export type WeakSegment = {
  fileId: string;
  fileName: string;
  start: number;
  end: number;
  reason: string;
  recordedAt: number;
};
export type MemoryEvent = {
  kind:
    | 'extraction'
    | 'discrepancy'
    | 'timeline'
    | 'issue'
    | 'finding'
    | 'authority';
  summary: string;
  source: string;
  recordedAt: number;
  /** For a chat finding: the cited file and where in it. */
  fileId?: string;
  locator?: string;
  /** For an authority: the research question it answered, and its link. */
  issue?: string;
  url?: string;
};
/** A case or statute legal research found for this matter. */
export type CaseAuthority = {
  /** What it holds or says, as research returned it. */
  summary: string;
  /** Title, citation, court and date. */
  source: string;
  url: string;
  /** The question it was found for. */
  issue: string;
};

/**
 * Keep the authorities legal research found, with the question each
 * answered, so later questions and research start from them instead of
 * searching again. Each keeps its link, so it is reopened, never trusted.
 */
export function rememberAuthorities(
  projectDir: string,
  authorities: CaseAuthority[],
  now = Date.now()
) {
  return updateCaseMemory(projectDir, memory => {
    const fresh = new Map(authorities.map(item => [item.url, item]));
    memory.events = memory.events.filter(
      event => event.kind !== 'authority' || !fresh.has(event.url ?? '')
    );
    for (const item of fresh.values())
      memory.events.push({ kind: 'authority', ...item, recordedAt: now });
  });
}
export type CaseFinding = {
  summary: string;
  source: string;
  fileId: string;
  locator: string;
};

/**
 * Keep cited facts that chat answers found, so later questions start from
 * them. Each keeps its source passage, so it is reopened, never trusted.
 */
export function rememberFindings(
  projectDir: string,
  findings: CaseFinding[],
  now = Date.now()
) {
  return updateCaseMemory(projectDir, memory => {
    const fresh = new Map(
      findings.map(finding => [
        finding.fileId + '|' + finding.locator + '|' + finding.summary,
        finding,
      ])
    );
    // A repeated finding moves to the end as the most recent.
    memory.events = memory.events.filter(
      event =>
        event.kind !== 'finding' ||
        !fresh.has(event.fileId + '|' + event.locator + '|' + event.summary)
    );
    for (const finding of fresh.values())
      memory.events.push({
        kind: 'finding',
        ...finding,
        recordedAt: now,
      });
  });
}
export type CaseMemory = {
  version: 1;
  people: { name: string; role?: string; source: string }[];
  events: MemoryEvent[];
  weakSegments: WeakSegment[];
  updatedAt: number;
};

const empty = (): CaseMemory => ({
  version: 1,
  people: [],
  events: [],
  weakSegments: [],
  updatedAt: 0,
});

export function caseMemoryPath(projectDir: string) {
  return path.join(projectDir, 'case-memory.json');
}

export async function readCaseMemory(projectDir: string): Promise<CaseMemory> {
  return loadMemory(projectDir).catch(() => empty());
}
async function loadMemory(projectDir: string): Promise<CaseMemory> {
  try {
    const raw = JSON.parse(
      await readFile(caseMemoryPath(projectDir), 'utf8')
    ) as Partial<CaseMemory>;
    if (raw?.version !== 1) throw new Error('Unknown case memory version');
    return {
      version: 1,
      people: Array.isArray(raw.people) ? raw.people : [],
      events: Array.isArray(raw.events) ? raw.events : [],
      weakSegments: Array.isArray(raw.weakSegments) ? raw.weakSegments : [],
      updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty();
    throw error;
  }
}

// Atomic merge-and-write: concurrent indexing completions must never lose
// each other's entries, so updates serialize per project directory.
const memoryWrites = new Map<string, Promise<void>>();
export async function updateCaseMemory(
  projectDir: string,
  mutate: (memory: CaseMemory) => void
): Promise<CaseMemory> {
  const prior = memoryWrites.get(projectDir) ?? Promise.resolve();
  let result: CaseMemory = empty();
  const write = prior.then(async () => {
    await mkdir(projectDir, { recursive: true, mode: 0o700 });
    const memory = await loadMemory(projectDir);
    mutate(memory);
    memory.people = dedupe(memory.people, p =>
      JSON.stringify([p.name, p.role, p.source])
    );
    memory.weakSegments = dedupe(
      memory.weakSegments,
      w => w.fileId + '|' + w.start + '|' + w.end
    );
    memory.events = dedupe(memory.events, e =>
      JSON.stringify([
        e.kind,
        e.summary,
        e.source,
        e.fileId,
        e.locator,
        e.url,
        e.issue,
      ])
    );
    memory.updatedAt = Date.now();
    const tmp = caseMemoryPath(projectDir) + '.tmp';
    await writeFile(tmp, JSON.stringify(memory, null, 1), {
      encoding: 'utf8',
      mode: 0o600,
    });
    await rename(tmp, caseMemoryPath(projectDir));
    result = memory;
  });
  memoryWrites.set(
    projectDir,
    write.catch(() => {})
  );
  await write;
  return result;
}
function dedupe<T>(items: T[], key: (item: T) => string) {
  const seen = new Set<string>();
  return items.filter(item => {
    const k = key(item);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Search all saved events before taking a bounded page. */
export async function caseMemoryPage(
  projectDir: string,
  query = '',
  offset = 0,
  size = 50,
  kind?: MemoryEvent['kind']
) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const { events, updatedAt } = await loadMemory(projectDir);
  const matches = events.filter(event => {
    if (kind && event.kind !== kind) return false;
    const fields = [
      event.summary,
      event.source,
      event.issue,
      event.locator,
      event.fileId,
    ]
      .join(' ')
      .toLowerCase();
    return terms.every(word => fields.includes(word));
  });
  const start = Math.max(0, Math.trunc(offset));
  return {
    updatedAt,
    total: matches.length,
    events: matches.slice(
      start,
      start + Math.max(1, Math.min(100, Math.trunc(size)))
    ),
  };
}
