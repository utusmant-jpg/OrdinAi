// Presentational formatting for matter dates, counts and status tones.
// Pure helpers only: no state, persistence or IPC.

export type Tone = 'success' | 'warning' | 'danger' | 'info' | 'accent';

const dayMs = 86_400_000;
const hearingDates = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
const shortDates = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

function startOfDay(time: number) {
  const date = new Date(time);
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate()
  ).getTime();
}

/** Parses the saved `YYYY-MM-DD` hearing date as a local calendar day. */
export function hearingDay(value?: string) {
  const match = value?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return undefined;
  const date = new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3])
  );
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export function hearingCountdown(value?: string, now = Date.now()) {
  const date = hearingDay(value);
  if (!date) return undefined;
  const days = Math.round((date.getTime() - startOfDay(now)) / dayMs);
  const relative =
    days === 0
      ? 'Today'
      : days === 1
        ? 'Tomorrow'
        : days > 1
          ? `In ${days} days`
          : days === -1
            ? 'Yesterday'
            : `${-days} days ago`;
  const tone: Tone | undefined =
    days < 0 ? undefined : days <= 7 ? 'warning' : 'accent';
  return {
    date,
    days,
    relative,
    tone,
    label: hearingDates.format(date),
    short: shortDates.format(date),
  };
}

export function activityLabel(time: number, now = Date.now()) {
  const days = Math.round((startOfDay(now) - startOfDay(time)) / dayMs);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days} days ago`;
  return shortDates.format(time);
}

export function plural(count: number, one: string, many = one + 's') {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`;
}

export function initials(name: string) {
  const words = name
    .replace(/\b(?:v|vs|people|state|united|states|of|the|in|re)\b\.?/gi, ' ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  const picked = (words.length ? words : name.split(/\s+/)).slice(0, 2);
  return picked.map(word => word[0]?.toLocaleUpperCase() ?? '').join('') || '·';
}
