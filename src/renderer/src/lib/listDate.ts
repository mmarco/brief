/**
 * The one date rule for lists and status lines (docs/DESIGN.md "Dates and
 * times"): never seconds, never mono. Search, the Sources rail, Inbox, Content
 * and People rows use `formatListDate`; reader headers and "last import"
 * lines use `formatRecordDate`; import windows use `formatDay`.
 *
 * An all-day record's timestamp is its all-day date key
 * (fix-all-day-calendar-dates) and reads as its date alone, never shifted by
 * the Mac's zone.
 */
import { dateOfAllDayKey } from '../../../shared/web/allDayDate.js';

function allDayDate(key: number): Date {
  const [y, m, d] = dateOfAllDayKey(key).split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!));
}

/**
 * A row's date (search-ask-together): the time alone only for a record from
 * today in the Mac's zone, "Yesterday" for yesterday, otherwise the day, with
 * the year when it is not this year. `now` is injected so tests pin the day.
 */
export function formatListDate(ms: number, allDay: boolean, now: number, locale?: string): string {
  if (!Number.isFinite(ms)) return '';
  const today = new Date(now);
  if (allDay) {
    const date = allDayDate(ms);
    const sameYear = date.getUTCFullYear() === today.getFullYear();
    return new Intl.DateTimeFormat(locale, {
      timeZone: 'UTC',
      month: 'short',
      day: 'numeric',
      ...(sameYear ? {} : { year: 'numeric' }),
    }).format(date);
  }
  const d = new Date(ms);
  const dayStart = (x: Date): number => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((dayStart(today) - dayStart(d)) / 86_400_000);
  if (days === 0) return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(d);
  if (days === 1) return 'Yesterday';
  return new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    ...(d.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }),
  }).format(d);
}

/** A record's full date: "Wed, Sep 30, 2026 · 11:38 PM", or "Wed, Sep 30, 2026 · All day". */
export function formatRecordDate(ms: number, allDay: boolean, locale?: string): string {
  if (!Number.isFinite(ms)) return '';
  if (allDay) {
    const day = new Intl.DateTimeFormat(locale, {
      timeZone: 'UTC',
      weekday: 'short',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }).format(allDayDate(ms));
    return `${day} · All day`;
  }
  const d = new Date(ms);
  const day = new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(d);
  const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(d);
  return `${day} · ${time}`;
}

/** A day without a time, for import windows and week labels: "Sep 30, 2025". */
export function formatDay(ms: number, locale?: string): string {
  if (!Number.isFinite(ms)) return '';
  return new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric' }).format(new Date(ms));
}
