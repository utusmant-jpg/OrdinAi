import type { LibraryFile } from '../workspace-state';
import {
  authorityIssues,
  type CountSource,
  type DefenseFinding,
  findingSourceState,
} from './defense-record';

// Read only an instrument chosen by counsel. An offense date is a suggestion
// only when described in the count itself. Ignore headers and filing dates.
export function chargeSuggestions(
  file: LibraryFile,
  passages: { locator: string; text: string }[]
) {
  const rows: CountSource[] = [];
  const date =
    /\b(?:on or about|offense date|date of (?:the )?offense|alleged date)\s*:?\s*((?:\d{1,2}[/-]\d{1,2}[/-]\d{2,4})|(?:\d{4}-\d{2}-\d{2})|(?:[a-z]{3,9}\s+\d{1,2},?\s+\d{4}))\b/i;
  for (const { locator, text } of passages) {
    const counts = [
      ...text.matchAll(
        /(?:^|\n)\s*count\s+(?:no\.?\s*)?(\d+[A-Z]?|[IVXLCDM]+|one|two|three|four|five|six|seven|eight|nine|ten)\b/gi
      ),
    ];
    for (const [i, hit] of counts.entries()) {
      const block = text.slice(hit.index, counts[i + 1]?.index);
      rows.push({
        fileId: file.id,
        locator,
        count: 'Count ' + hit[1].toUpperCase(),
        allegedDate: date.exec(block)?.[1] ?? '',
        sha256: file.sha256,
      });
    }
  }
  return rows;
}

export function statutorySources(row: DefenseFinding) {
  return (row.authorities ?? []).filter(
    a =>
      (a.sourcePart === 'statute' || a.bindingRank === 'enacted-law') &&
      a.pinpoint?.trim() &&
      a.weight !== 'unverified' &&
      a.posture === 'supporting' &&
      a.treatmentStatus !== 'negative' &&
      !authorityIssues(a).length
  );
}

export function lawReview(row: DefenseFinding) {
  const review = row.history?.at(-1);
  if (
    !review?.law ||
    row.status !== 'confirmed' ||
    row.status !== review.status ||
    row.correction !== review.correction ||
    !row.countSource?.allegedDate.trim()
  )
    return;
  const authority = statutorySources(row).find(
    a => a.id === review.law?.authorityId
  );
  return authority ? { authority, ...review.law } : undefined;
}

export function countAvailable(source: CountSource, files: LibraryFile[]) {
  return files.some(
    f =>
      f.id === source.fileId &&
      f.sourceStatus !== 'failed' &&
      (!source.sha256 || f.sha256 === source.sha256)
  );
}

export function countAnalysis(rows: DefenseFinding[], files: LibraryFile[]) {
  type Issue = {
    charge: string;
    element: string;
    source?: CountSource;
    support: DefenseFinding[];
    contrary: DefenseFinding[];
    unresolved: DefenseFinding[];
    gaps: number;
  };
  const groups = new Map<string, Issue>();
  for (const row of rows) {
    if (row.privateNote) continue;
    const source = row.countSource;
    // Identical count numbers on a superseding instrument stay separate.
    const key = JSON.stringify([
      source?.fileId,
      source?.sha256,
      source?.locator,
      source?.count,
      source?.allegedDate,
      row.charge.trim(),
      row.element.trim(),
    ]);
    const group: Issue = groups.get(key) ?? {
      charge: row.charge,
      element: row.element,
      source,
      support: [],
      contrary: [],
      unresolved: [],
      gaps: 0,
    };
    groups.set(key, group);
    if (
      (source && !countAvailable(source, files)) ||
      findingSourceState(row, files) !== 'current' ||
      !row.locator.trim() ||
      (row.secondFileId && !row.secondLocator?.trim()) ||
      files.some(
        f =>
          f.sourceStatus === 'failed' &&
          (row.fileId === f.id || row.secondFileId === f.id)
      )
    ) {
      group.gaps++;
      continue;
    }
    if (
      row.direction === 'unresolved' ||
      row.status !== 'confirmed' ||
      row.secondFileId
    )
      group.unresolved.push(row);
    else if (row.direction === 'supports') group.support.push(row);
    else group.contrary.push(row);
  }
  return [...groups.values()];
}

// The two accounts are proposed tests of the actual observations. Never
// manufacture a competing fact when one side has no evidence.
export function competingAccounts(
  group: ReturnType<typeof countAnalysis>[number]
) {
  const { support, contrary, element } = group;
  if (!support.length || !contrary.length) return [];
  const check = /identit|identif|recognition|presence/i.test(element)
    ? 'Compare the first description and viewing conditions with independent footage at that time.'
    : /time|sequence|order|alibi/i.test(element)
      ? 'Align independent timestamps and check clock drift. Discard any sequence outside the verified interval.'
      : /consent|permission|authoriz/i.test(element)
        ? 'Check the complete exchange for scope, conditions and any withdrawal before the disputed act.'
        : /possess|control|ownership/i.test(element)
          ? 'Trace access and custody before and after the event. Check who else could exercise control.'
          : 'Compare the same time, place and subject using an independent record.';
  const examples = (rows: DefenseFinding[]) =>
    rows.map(r => r.correction || r.observation);
  return [support, contrary].map((rows, i) => ({
    account: examples(rows),
    counter: examples(i === 0 ? contrary : support),
    check,
    next: rows.find(r => r.nextStep.trim())?.nextStep,
  }));
}
