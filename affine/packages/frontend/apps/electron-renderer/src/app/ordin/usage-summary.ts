import { formatCost } from '@affine/electron/ordin-pricing';
import type { UsageJob, UsageSummary } from '@affine/electron/ordin-usage';
import { useEffect, useState } from 'react';

/**
 * Estimated cloud AI spending, for one matter or (without a projectId) for
 * every matter. Updates as Ordin works; undefined until the first read and
 * outside the desktop app.
 */
export function useUsageSummary(projectId?: string, all = false) {
  const [summary, setSummary] = useState<UsageSummary>();
  useEffect(() => {
    const bridge = window.ordinUsage;
    setSummary(undefined);
    if (!bridge || (!projectId && !all)) return;
    let live = true;
    let request = 0;
    const load = () => {
      const generation = ++request;
      bridge
        .summary(all ? undefined : projectId)
        .then(next => {
          if (live && request === generation) setSummary(next);
        })
        .catch(() => {});
    };
    load();
    const unsubscribe = bridge.onChange(changed => {
      if (all || changed === projectId) load();
    });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [projectId, all]);
  return summary;
}

/** Return an empty line before any use. */
export function matterSpendLine(summary: UsageSummary | undefined) {
  if (summary?.unreadable) return 'Usage history is unavailable.';
  const pending = summary?.reserved
    ? 'Pending or interrupted requests · ' + formatCost(summary.reserved) + '.'
    : '';
  if (!summary?.lines.length) return pending;
  const requests = summary.lines.reduce((sum, line) => sum + line.requests, 0);
  if (summary.unpriced === requests)
    return (
      'No price is available for the models used in this case. ' + pending
    ).trim();
  return (
    'Estimated cloud AI usage for this case · ' +
    formatCost(summary.cost) +
    (summary.lines.some(line => line.provider === 'vercel-pass')
      ? ' including Token Pass credit'
      : '') +
    (summary.unpriced ? ' plus unpriced requests' : '') +
    '.' +
    (pending ? ' ' + pending : '')
  );
}

export const jobNames: Record<UsageJob, string> = {
  pictures: 'Pictures and video',
  recordings: 'Recordings',
  overview: 'Case overview',
  files: 'Reading each file',
  chat: 'Chat',
  research: 'Legal research',
  other: 'Other',
};

/** Spending per kind of work, largest first, for the Settings breakdown. */
export function spendByJob(summary: UsageSummary | undefined) {
  const totals = new Map<UsageJob, { cost: number; unpriced: number }>();
  for (const line of summary?.lines ?? []) {
    const total = totals.get(line.job) ?? { cost: 0, unpriced: 0 };
    total.unpriced +=
      line.unpriced ?? (line.cost === undefined ? line.requests : 0);
    total.cost += line.cost ?? 0;
    totals.set(line.job, total);
  }
  return [...totals.entries()]
    .map(([job, total]) => ({ job, name: jobNames[job], ...total }))
    .sort((a, b) => b.cost - a.cost);
}

/** Collapse the same model across jobs and cases, keeping each route separate. */
export function usageByModel(summary: UsageSummary) {
  const groups = new Map<
    string,
    {
      provider: string;
      model: string;
      requests: number;
      input: number;
      cached: number;
      written: number;
      output: number;
      seconds: number;
      cost: number;
      unpriced: number;
    }
  >();
  for (const line of summary.lines) {
    const key = line.provider + ':' + line.model;
    const row = groups.get(key) ?? {
      provider: line.provider,
      model: line.model,
      requests: 0,
      input: 0,
      cached: 0,
      written: 0,
      output: 0,
      seconds: 0,
      cost: 0,
      unpriced: 0,
    };
    row.requests += line.requests;
    row.input += Math.max(
      0,
      (line.input ?? 0) - (line.cachedInput ?? 0) - (line.cacheWrite ?? 0)
    );
    row.cached += line.cachedInput ?? 0;
    row.written += line.cacheWrite ?? 0;
    row.output += line.output ?? 0;
    row.seconds += line.audioSeconds ?? 0;
    row.cost += line.cost ?? 0;
    row.unpriced +=
      line.unpriced ?? (line.cost === undefined ? line.requests : 0);
    groups.set(key, row);
  }
  return [...groups.values()].sort(
    (a, b) => b.cost - a.cost || b.requests - a.requests
  );
}
