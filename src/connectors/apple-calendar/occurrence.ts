/**
 * The occurrence-key rule: THE single owner of what tells one occurrence of a
 * calendar item from another. Both the legacy Content mapper
 * (`event-mapper.ts`, regression tests only) and the source mapper
 * (`source-mapper.ts`) key rows through this module — a second implementation
 * would split one person's history across two keys the first time they
 * disagreed (`dec-5aa0e00a`).
 */
import type { RawEvent } from './native/index.js';

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** Built once per zone: every all-day occurrence of a zoned calendar needs one. */
const dateKeyFormats = new Map<string, Intl.DateTimeFormat | null>();

/** YYYY-MM-DD of `ms` in `timeZone`, or null for a zone this ICU build does not know. */
export function zonedDate(ms: number, timeZone: string): string | null {
  let format = dateKeyFormats.get(timeZone);
  if (format === undefined) {
    try {
      format = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    } catch {
      format = null;
    }
    dateKeyFormats.set(timeZone, format);
  }
  if (format === null) return null;
  const parts = format.formatToParts(ms);
  const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** The local date of `ms`, and its local time for a timed event. */
export function localDate(ms: number): string {
  const local = new Date(ms);
  return `${local.getFullYear()}-${pad2(local.getMonth() + 1)}-${pad2(local.getDate())}`;
}

/**
 * What tells occurrences of one series apart, stable for as long as the
 * occurrence itself does not move:
 *   - a timed event with a zone: its start instant (ms)
 *   - an all-day event: its date (the binding's start day), in its own zone
 *     when it has one
 *   - a floating timed event: its local date and time
 * A floating event's start instant follows the Mac's time zone, so keying it
 * on ms would give every birthday and holiday a second row after a trip.
 */
export function occurrenceKey(
  raw: Pick<RawEvent, 'startMs' | 'allDay' | 'timeZone'> & Partial<Pick<RawEvent, 'startDay'>>,
): string {
  if (!raw.allDay && raw.timeZone) return String(raw.startMs);
  // The binding's own start day when it reports one (fix-all-day-calendar-dates):
  // the same date the lines below derive whenever the zones agree.
  if (raw.allDay && raw.startDay) return raw.startDay;
  if (raw.allDay && raw.timeZone) {
    const date = zonedDate(raw.startMs, raw.timeZone);
    if (date !== null) return date;
  }
  const date = localDate(raw.startMs);
  if (raw.allDay) return date;
  const local = new Date(raw.startMs);
  return `${date}T${pad2(local.getHours())}:${pad2(local.getMinutes())}`;
}
