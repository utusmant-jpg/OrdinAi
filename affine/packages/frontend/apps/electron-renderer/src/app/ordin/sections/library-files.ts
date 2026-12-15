import type { DiscoveryFile } from '@affine/electron/ordin-discovery';

import type { LibraryFile, WorkspaceState } from '../workspace-state';

export function fileVersionLabels(files: LibraryFile[]) {
  const replaced = new Set(files.map(file => file.replacesFileId));
  const groups = new Map<string, LibraryFile[]>();
  const labels = new Map<string, string>();
  for (const file of files) {
    const prior = replaced.has(file.id);
    const label = file.replacesFileId
      ? prior
        ? 'Prior replacement'
        : 'Replacement'
      : prior
        ? 'Prior version'
        : undefined;
    if (!label) continue;
    labels.set(file.id, label);
    const key = JSON.stringify([file.name, label]);
    const group = groups.get(key);
    if (group) group.push(file);
    else groups.set(key, [file]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort(
      (a, b) =>
        (a.receivedAt ?? a.updatedAt) - (b.receivedAt ?? b.updatedAt) ||
        a.id.localeCompare(b.id)
    );
    const bates = group.map(file => file.bates);
    const digests = group.map(file => file.sha256?.slice(0, 8));
    const unique = (values: (string | undefined)[]) =>
      values.every(Boolean) && new Set(values).size === group.length;
    const identifiers =
      unique(bates) && bates.every(value => value && value.length <= 12)
        ? bates
        : unique(digests)
          ? digests
          : group.map((_, index) => '#' + (index + 1));
    group.forEach((file, index) => {
      const role = labels.get(file.id);
      labels.set(
        file.id,
        (role === 'Prior replacement' ? 'Earlier' : role) +
          ' · ' +
          identifiers[index]
      );
    });
  }
  return labels;
}

export function mergeFiles(
  previous: WorkspaceState,
  incoming: DiscoveryFile[]
) {
  const byId = new Map(previous.files.map(f => [f.id, f]));
  let changed = false;
  for (const f of incoming) {
    const existing = byId.get(f.id);
    if (
      !existing ||
      (existing.projectId === f.projectId &&
        (!existing.sourceStatus ||
          existing.updatedAt < f.updatedAt ||
          (existing.updatedAt === f.updatedAt &&
            (existing.sourceStatus !== f.sourceStatus ||
              existing.passageCount !== f.passageCount ||
              existing.recordingProgress?.done !== f.recordingProgress?.done ||
              existing.recordingProgress?.total !==
                f.recordingProgress?.total ||
              existing.textIndexed !== f.textIndexed ||
              existing.imageOcr !== f.imageOcr))))
    ) {
      byId.set(f.id, f);
      changed = true;
    }
  }
  return changed
    ? {
        ...previous,
        files: [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt),
      }
    : previous;
}
