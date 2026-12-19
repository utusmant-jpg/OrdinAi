import { auditDigest, createAuditEvent } from './protection';
import { restoreWorkspaceParts, type WorkspaceState } from './workspace-state';

function check(ok: unknown): asserts ok {
  if (!ok)
    throw new Error(
      'The backup has unsupported or inconsistent project data. No project was added.'
    );
}
function companionKey(key: string, projectId: string, files: Set<string>) {
  const groups = 'ordin-voice-groups/' + projectId + '/';
  if (key.startsWith(groups)) return files.has(key.slice(groups.length));
  const prefix = 'ordin-working-transcript/' + projectId + '/';
  if (key.startsWith(prefix)) return files.has(key.slice(prefix.length));
  const alignment = 'ordin-recording-alignment/' + projectId + '/';
  if (!key.startsWith(alignment)) return false;
  const ids = key.slice(alignment.length).split('/');
  return ids.length === 2 && ids.every(id => files.has(id));
}

// Restrict exports to this project's records. Browser preferences, keys,
// research sessions, other matters and global prompts never enter the slice.
export function portableSnapshot(
  state: WorkspaceState,
  projectId: string,
  storage: Storage
) {
  const project = state.projects.find(item => item.id === projectId);
  check(project);
  const files = state.files.filter(f => f.projectId === projectId);
  const ids = new Set(files.map(f => f.id));
  const local: Record<string, string> = {};
  for (let i = 0; i < storage.length; i++) {
    const name = storage.key(i);
    if (name && companionKey(name, projectId, ids)) {
      const value = storage.getItem(name);
      if (value !== null) local[name] = value;
    }
  }
  const workspace: WorkspaceState = {
    projects: [project],
    files,
    reviews: state.reviews.filter(row => row.projectId === projectId),
    threads: state.threads.filter(thread => thread.projectId === projectId),
    auditLog: state.auditLog?.filter(row => row.projectId === projectId),
    bots: [],
    quickActions: [],
  };
  const text = JSON.stringify(
    { version: 1, workspace, local },
    (name, value) => {
      if (
        /^(?:apiKey|accessToken|refreshToken|password|passphrase|authorization|cookies?|session|publisherSession|alwaysShareWithAssistant)$/i.test(
          name
        )
      )
        return undefined;
      if (
        (name === 'projectId' ||
          name === 'contextProjectId' ||
          name === 'appliedToProjectId') &&
        value &&
        value !== projectId
      )
        throw new Error(
          'A record refers to another project. Check its sources before exporting.'
        );
      return value;
    }
  );
  check(
    !restoreWorkspaceParts(JSON.stringify(JSON.parse(text).workspace)).setAside
      .length
  );
  return text;
}

export async function mergePortableProject(
  state: WorkspaceState,
  text: string,
  projectId: string,
  checksum: string
) {
  const data = JSON.parse(text, (key, value) => {
    if (
      ['projectId', 'contextProjectId', 'appliedToProjectId'].includes(key) &&
      value
    )
      check(value === projectId);
    if (key === 'alwaysShareWithAssistant') return undefined;
    return value;
  });
  check(data?.version === 1 && data.local && typeof data.local === 'object');
  const read = restoreWorkspaceParts(JSON.stringify(data.workspace));
  const saved = read.state;
  check(
    !read.setAside.length &&
      saved.projects.length === 1 &&
      saved.projects[0].id === projectId
  );
  if (state.projects.some(project => project.id === projectId))
    throw new Error(
      'This project already exists. Restore into a clean profile to keep both copies separate.'
    );
  const project = { ...saved.projects[0] };
  delete project.alwaysShareWithAssistant;
  if (project.recordingPreparation?.status === 'started')
    delete project.recordingPreparation;
  for (const field of ['files', 'threads', 'reviews'] as const) {
    const taken = new Set(state[field].map(row => row.id));
    for (const row of saved[field]) {
      check(row.projectId === projectId && !taken.has(row.id));
      taken.add(row.id);
    }
  }
  const files = new Set(saved.files.map(f => f.id));
  const local = new Map<string, string>();
  for (const [name, value] of Object.entries(data.local)) {
    check(
      companionKey(name, projectId, files) &&
        typeof value === 'string' &&
        JSON.parse(value)
    );
    local.set(name, value);
  }
  const history = [...(state.auditLog ?? [])];
  for (const old of saved.auditLog ?? []) {
    check(
      old.projectId === projectId && (await auditDigest(old)) === old.digest
    );
    // Preserve event details and times. The source chain spans other matters,
    // so bind the imported events into the destination chain.
    const event = {
      ...old,
      previousDigest: history.at(-1)?.digest ?? 'genesis',
    };
    event.digest = await auditDigest(event);
    history.push(event);
  }
  history.push(
    await createAuditEvent(history, {
      action: 'workspace-backup-restored',
      subject: 'Portable project restored',
      projectId,
      contentDigest: checksum,
    })
  );
  return {
    local,
    workspace: {
      ...state,
      projects: [...state.projects, project],
      files: [...state.files, ...saved.files],
      threads: [...state.threads, ...saved.threads],
      reviews: [...state.reviews, ...saved.reviews],
      auditLog: history.slice(-1000),
    } satisfies WorkspaceState,
  };
}
