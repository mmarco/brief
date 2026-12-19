export const INBOX_DATE_PRESETS = [
  ['14-days', 'Last 14 days'],
  ['30-days', 'Last 30 days'],
  ['3-months', 'Last 3 months'],
  ['12-months', 'Last 12 months'],
  ['last-year', 'Last year'],
  ['year-to-date', 'Year to date'],
] as const;

export type InboxDateRange = (typeof INBOX_DATE_PRESETS)[number][0] | { months: number };
export interface InboxDateBounds {
  from: number;
  before: number;
}

export const DEFAULT_INBOX_DATE_RANGE = '30-days';
const MIN_DATE = -8_640_000_000_000_000;

export function inboxDateRangeLabel(range: InboxDateRange): string {
  if (typeof range === 'object')
    return `Last ${range.months.toLocaleString()} ${range.months === 1 ? 'month' : 'months'}`;
  return INBOX_DATE_PRESETS.find(([value]) => value === range)![1];
}

export function parseInboxCustomMonths(value: string): number | null {
  const months = Number(value);
  return /^\d+$/.test(value.trim()) && Number.isSafeInteger(months) && months > 0 ? months : null;
}

export function inboxReadBounds(now = Date.now()): InboxDateBounds {
  return inboxDateBounds('30-days', now);
}

export function hasReadStatus(timestamp: number | null | undefined, now = Date.now()): boolean {
  const { from, before } = inboxReadBounds(now);
  return timestamp != null && timestamp >= from && timestamp < before;
}

export function inboxDateBounds(range: InboxDateRange, now = Date.now()): InboxDateBounds {
  const from = new Date(now);
  from.setHours(0, 0, 0, 0);
  const before = new Date(from);
  before.setDate(before.getDate() + 1);

  if (range === 'last-year') {
    before.setMonth(0, 1);
    // At the end of December, `before` already points to January of the next year.
    before.setFullYear(from.getFullYear());
    from.setFullYear(from.getFullYear() - 1, 0, 1);
  } else if (range === 'year-to-date') {
    from.setMonth(0, 1);
  } else if (range === '14-days' || range === '30-days') {
    from.setDate(from.getDate() - (range === '14-days' ? 13 : 29));
  } else {
    const months = typeof range === 'object' ? range.months : range === '3-months' ? 3 : 12;
    const day = from.getDate();
    // Resolve the end of the target month before clamping the original day.
    from.setMonth(from.getMonth() - months + 1, 0);
    if (day < from.getDate()) from.setDate(day);
  }
  return { from: Number.isNaN(from.getTime()) ? MIN_DATE : from.getTime(), before: before.getTime() };
}
