/**
 * How a Google Calendar occurrence's time reads: all-day dates as dates (the
 * end is exclusive) with no zone arithmetic, and timed instants in their own
 * zones, named. Shared by the Content list rows and the detail view.
 */
import type { CalendarWhen } from '../../../shared/web/sourceInspection';
import { dateOfAllDayKey } from '../../../shared/web/allDayDate';

/** The calendar date of `YYYY-MM-DD`, formatted as a date with no zone arithmetic. */
function dateOnly(date: string, locale?: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Intl.DateTimeFormat(locale, {
    timeZone: 'UTC',
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(new Date(Date.UTC(y!, m! - 1, d!)));
}
/**
 * An all-day record's date from its timestamp, the all-day date key
 * (fix-all-day-calendar-dates): the date alone, never shifted by the Mac's zone.
 */
export function formatAllDayKey(key: number, locale?: string): string {
  return `${dateOnly(dateOfAllDayKey(key), locale)} (all day)`;
}
function instant(ms: number, zone: string | null, locale?: string): string {
  const options: Intl.DateTimeFormatOptions = {
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  };
  try {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone: zone ?? 'UTC' }).format(new Date(ms));
  } catch {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(new Date(ms));
  }
}
/** "When" of an occurrence: all-day dates (the end is exclusive), or both instants in their own zones. */
export function formatCalendarWhen(when: CalendarWhen, locale?: string): string {
  if (when.allDay && when.startDate) {
    const last = when.endDate ? lastDay(when.endDate) : when.startDate;
    return last > when.startDate
      ? `${dateOnly(when.startDate, locale)} – ${dateOnly(last, locale)} (all day)`
      : `${dateOnly(when.startDate, locale)} (all day)`;
  }
  if (when.start === null) return 'Time not recorded';
  const start = instant(when.start, when.startZone, locale);
  if (when.end === null || when.end === when.start) return start;
  return `${start} – ${instant(when.end, when.endZone ?? when.startZone, locale)}`;
}
/** The last day of an all-day event whose exclusive end date is `endDate`. */
function lastDay(endDate: string): string {
  const [y, m, d] = endDate.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! - 1)).toISOString().slice(0, 10);
}
/** A zone line when the event names zones: e.g. "America/New_York → Europe/London". */
export function zoneLine(when: CalendarWhen): string | null {
  if (when.allDay) return null;
  if (when.startZone && when.endZone && when.startZone !== when.endZone)
    return `Time zones: ${when.startZone} → ${when.endZone}`;
  return when.startZone ? `Time zone: ${when.startZone}` : null;
}
