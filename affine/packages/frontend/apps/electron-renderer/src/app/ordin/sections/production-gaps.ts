import type { ProductionItem } from '@affine/electron/ordin-discovery';

// Numbering can be intentionally discontinuous. Surface gaps only inside
// the ledger. A gap is a question about the numbering, never proof of loss.
export function productionGaps(items: ProductionItem[]) {
  const series = new Map<
    string,
    { start: number; end: number; width: number }[]
  >();
  for (const item of items) {
    if (!item.bates || item.status === 'ambiguous') continue;
    const range =
      /^([A-Z][A-Z_ -]{0,32}?)(\d{2,12})(?:\s*[-–—]\s*([A-Z][A-Z_ -]{0,32}?)?(\d{2,12}))?$/.exec(
        item.bates.trim().toUpperCase()
      );
    if (!range || (range[3] && range[3] !== range[1])) continue;
    const start = Number(range[2]);
    const end = Number(range[4] ?? range[2]);
    if (end < start) continue;
    const group = series.get(range[1]) ?? [];
    group.push({ start, end, width: range[2].length });
    series.set(range[1], group);
  }
  const gaps: string[] = [];
  for (const [prefix, group] of series) {
    group.sort((a, b) => a.start - b.start);
    let through = group[0].end;
    for (const { start, end, width } of group.slice(1)) {
      const label = (n: number) => prefix + String(n).padStart(width, '0');
      if (start > through + 1)
        gaps.push(
          start === through + 2
            ? label(through + 1)
            : label(through + 1) + ' – ' + label(start - 1)
        );
      through = Math.max(through, end);
    }
  }
  return gaps;
}
