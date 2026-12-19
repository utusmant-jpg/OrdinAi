import {
  accountedPdf,
  type ProductionBatch,
  usesTextIndex,
} from '@affine/electron/ordin-discovery';
import { recordingKind } from '@affine/electron/ordin-recordings';

import type { DefenseFinding } from '../sections/defense-record';
import {
  type IssueCandidate,
  type ScanDocument,
  scanForUnstatedIssues,
  scanPassages,
} from './issue-scan';

export type IssueScanResult = {
  candidates: IssueCandidate[];
  inventoryFiles: number;
  scannedFiles: number;
  scannedPassages: number;
  partialFiles: number;
};

export async function scanProjectIssues(
  projectId: string,
  findings: DefenseFinding[],
  signal?: AbortSignal,
  receipts: ProductionBatch[] = []
): Promise<IssueScanResult | { error: string }> {
  const api = window.ordinDiscovery;
  if (!api) return { error: 'Case discovery is unavailable in this window.' };
  const listed = await api.list(projectId);
  if (!listed.ok) return { error: listed.error };
  const findingRows = findings.map(row => ({
    charge: row.charge,
    element: row.element,
  }));
  const documents: ScanDocument[] = [];
  const aliases = new Map<string, string[]>();
  // Link renamed supplements only by content digest, never by a similar name.
  for (const batch of receipts)
    for (const item of batch.items) {
      if (item.status === 'ambiguous') continue;
      const digest = item.expectedSha256 ?? item.sha256;
      if (!digest) continue;
      const key = digest.toLowerCase();
      const names = aliases.get(key) ?? [];
      names.push(item.name);
      aliases.set(key, names);
    }
  let partialFiles = 0;
  for (const file of listed.value) {
    signal?.throwIfAborted();
    if (file.projectId !== undefined && file.projectId !== projectId) continue;
    const sampledText = usesTextIndex(file);
    const doc: ScanDocument = {
      id: file.id,
      name: file.name,
      sha256: file.sha256,
      passages: [],
    };
    doc.aliases = file.sha256
      ? [...(aliases.get(file.sha256.toLowerCase()) ?? [])]
      : [];
    if (file.productionPath)
      doc.aliases.push(file.productionPath.split(/[\\/]/).at(-1) ?? file.name);
    documents.push(doc);
    try {
      const read =
        sampledText && api.readForQuery
          ? await api.readForQuery(projectId, file.id, [])
          : await api.read(projectId, file.id);
      if (
        !read.ok ||
        (read.value.projectId !== undefined &&
          read.value.projectId !== projectId) ||
        (read.value.id !== undefined && read.value.id !== file.id) ||
        file.sourceStatus === 'failed' ||
        read.value.sourceStatus === 'failed'
      ) {
        doc.unreadable = true;
        partialFiles++;
        continue;
      }
      doc.passages = scanPassages(read.value.passages);
      const pdf = read.value.pdfCoverage ?? file.pdfCoverage;
      if (
        sampledText ||
        (pdf
          ? !accountedPdf(pdf)
          : file.sourceStatus === 'partial' ||
            read.value.sourceStatus === 'partial' ||
            read.value.coverageNotes?.length) ||
        (file.recordingProgress &&
          file.recordingProgress.done < file.recordingProgress.total)
      )
        partialFiles++;
    } catch {
      doc.unreadable = true;
      partialFiles++;
      continue;
    }
    if (recordingKind(file.name) && window.ordinRecordings?.state) {
      const state = await window.ordinRecordings
        .state(projectId, file.id)
        .catch(() => undefined);
      if (state?.ok && state.value) doc.duration = state.value.plan.duration;
    }
  }
  signal?.throwIfAborted();
  return {
    candidates: scanForUnstatedIssues(documents, findingRows),
    inventoryFiles: documents.length,
    scannedFiles: documents.filter(doc => doc.passages.length).length,
    scannedPassages: documents.reduce((n, doc) => n + doc.passages.length, 0),
    partialFiles,
  };
}
