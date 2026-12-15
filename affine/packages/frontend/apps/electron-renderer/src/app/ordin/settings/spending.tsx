import { MATTER_LIMITS } from '@affine/electron/ordin-evidence';
import { formatCost } from '@affine/electron/ordin-pricing';
import { useEffect, useState } from 'react';

import { spendByJob, usageByModel, useUsageSummary } from '../usage-summary';

/** Estimated cloud AI spending across every case, by kind of work. */
export function SpendingSummary() {
  const summary = useUsageSummary(undefined, true);
  const [limit, setLocalLimit] = useState<number>();
  useEffect(() => {
    setLocalLimit(undefined);
  }, [summary?.preparationLimit]);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  async function setLimit(amount: number) {
    setSaving(true);
    const previous = limit;
    setLocalLimit(amount);
    try {
      const saved = await window.ordinUsage?.setPreparationLimit(amount);
      if (!saved) setLocalLimit(previous);
      setFailed(!saved);
    } catch {
      setLocalLimit(previous);
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }
  if (!summary) return null;
  if (summary.unreadable)
    return (
      <p className="ordin-setting-hint" role="alert">
        Usage history could not be read. Restore your usage file before resuming
        automatic reading.
      </p>
    );
  const jobs = spendByJob(summary);
  const models = usageByModel(summary);
  const plan = models.filter(m => m.provider === 'vercel-pass');
  const credit = plan.reduce((sum, m) => sum + m.cost, 0);
  const since = new Date(summary.since);
  const anyPriced = summary.lines.some(line => line.cost !== undefined);
  return (
    <section className="ordin-spending-group" aria-labelledby="ordin-spending">
      <label className="ordin-setting-row">
        <span className="ordin-setting-text">
          <strong>Automatic reading budget per case</strong>
          <span>
            Pause automatic reading if the next estimate would exceed the case
            budget. Chat, plan credit and pending requests count toward it. You
            can still ask questions.
          </span>
        </span>
        <select
          className="ordin-field"
          aria-label="Automatic reading budget per case"
          disabled={saving}
          value={limit ?? summary.preparationLimit ?? 0}
          onChange={event => void setLimit(Number(event.currentTarget.value))}
        >
          {MATTER_LIMITS.map(n => (
            <option key={n} value={n}>
              {n ? '$' + n : 'Off'}
            </option>
          ))}
        </select>
      </label>
      {failed && (
        <p className="ordin-setting-hint" role="alert">
          Could not save this budget. Your previous setting still applies.
        </p>
      )}
      <h4 id="ordin-spending" className="ordin-settings-subtitle">
        What Ordin has used so far
      </h4>
      <p className="ordin-setting-hint">
        Estimated from published prices since{' '}
        {since.toLocaleDateString(undefined, {
          month: 'long',
          day: 'numeric',
          year: 'numeric',
        })}
        . Your AI service’s bill is final.{' '}
        {!!plan.length && (
          <span>
            Totals include {formatCost(credit)} of Token Pass credit. This uses
            your plan allowance.{' '}
          </span>
        )}
        {summary.unpriced > 0 && (
          <span>
            Totals leave out {summary.unpriced}{' '}
            {summary.unpriced === 1 ? 'request' : 'requests'} with no known
            price.
          </span>
        )}
      </p>
      {jobs.length === 0 && !summary.reserved ? (
        <p className="ordin-setting-hint">Nothing has been used yet.</p>
      ) : (
        <ul className="ordin-setting-rows ordin-spending">
          {!!summary.reserved && (
            <li className="ordin-setting-row">
              <span className="ordin-setting-text">
                <strong>Still running or interrupted</strong>
              </span>
              <span className="ordin-spending-cost" data-tnum>
                {formatCost(summary.reserved)}
              </span>
            </li>
          )}
          {jobs.map(job => (
            <li key={job.job} className="ordin-setting-row">
              <span className="ordin-setting-text">
                <strong>{job.name}</strong>
              </span>
              <span className="ordin-spending-cost" data-tnum>
                {job.cost > 0 || !job.unpriced
                  ? formatCost(job.cost)
                  : 'not estimated'}
              </span>
            </li>
          ))}
          {jobs.length > 0 && (
            <li className="ordin-setting-row ordin-spending-total">
              <span className="ordin-setting-text">
                <strong>Estimated total</strong>
              </span>
              <span className="ordin-spending-cost" data-tnum>
                {anyPriced ? formatCost(summary.cost) : 'not estimated'}
              </span>
            </li>
          )}
        </ul>
      )}
      {!!models.length && (
        <details className="ordin-model-detail">
          <summary>Usage by model</summary>
          <p className="ordin-setting-hint">
            Uncached input is text or media read from scratch. Cache writes save
            input for reuse. Cache reads reuse it. Output includes generated
            answers and reasoning.
          </p>
          {models.map(m => (
            <div key={m.provider + ':' + m.model} className="ordin-setting-row">
              <span className="ordin-setting-text">
                <strong>{m.model}</strong>
                <span>
                  {m.provider === 'vercel-pass' ? 'Token Pass' : m.provider} ·{' '}
                  {m.requests.toLocaleString()}{' '}
                  {m.requests === 1 ? 'request' : 'requests'}
                </span>
                {!!(m.input + m.cached + m.written + m.output) && (
                  <span data-tnum>
                    {m.input.toLocaleString()} uncached input ·{' '}
                    {m.cached.toLocaleString()} cache reads ·{' '}
                    {m.written.toLocaleString()} cache writes ·{' '}
                    {m.output.toLocaleString()} output
                  </span>
                )}
                {!!m.seconds && (
                  <span>
                    {(m.seconds / 60).toLocaleString(undefined, {
                      maximumFractionDigits: 2,
                    })}{' '}
                    minutes of audio
                  </span>
                )}
              </span>
              <span className="ordin-spending-cost" data-tnum>
                {m.unpriced === m.requests
                  ? 'not estimated'
                  : formatCost(m.cost) +
                    (m.provider === 'vercel-pass' ? ' in credit' : '')}
              </span>
            </div>
          ))}
        </details>
      )}
    </section>
  );
}
