/**
 * Pure time helpers. DST-aware via `Intl.DateTimeFormat` rather than
 * naive UTC math. Used by the seed re-anchor and the calendar query
 * module to define "today's local window."
 */
import { allDayKey, dateOfAllDayKey } from '../web/allDayDate';

const FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();

function getFormatter(tz: string): Intl.DateTimeFormat {
  let f = FORMATTER_CACHE.get(tz);
  if (f === undefined) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    FORMATTER_CACHE.set(tz, f);
  }
  return f;
}

function defaultTz(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function partsInTz(ms: number, tz: string): LocalParts {
  const parts = getFormatter(tz).formatToParts(new Date(ms));
  const m: Record<string, string> = {};
  for (const p of parts) m[p.type] = p.value;
  return {
    year: Number(m.year),
    month: Number(m.month),
    day: Number(m.day),
    // Some Intl impls render 24 as "24" at midnight; coerce to 0.
    hour: Number(m.hour) % 24,
    minute: Number(m.minute),
    second: Number(m.second),
  };
}

/**
 * Returns the unix-ms instant corresponding to the given wall-clock
 * (year, month, day, hour, minute, second) in the given IANA TZ.
 *
 * Handles DST by iterating: pick a guess instant, ask Intl what wall
 * clock that maps to, adjust by the delta. Two iterations are enough
 * for any real timezone (the second pass converges across the offset
 * change at a DST transition).
 */
export function wallClockToMs(parts: LocalParts, tz: string): number {
  const utcGuess = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  let guess = utcGuess;
  for (let i = 0; i < 2; i++) {
    const got = partsInTz(guess, tz);
    const gotUtc = Date.UTC(got.year, got.month - 1, got.day, got.hour, got.minute, got.second);
    const delta = utcGuess - gotUtc;
    if (delta === 0) return guess;
    guess += delta;
  }
  return guess;
}

/** Unix ms of the start of "today" in the given IANA TZ. */
export function startOfTodayLocal(nowMs: number, tz?: string): number {
  const zone = tz ?? defaultTz();
  const p = partsInTz(nowMs, zone);
  return wallClockToMs({ year: p.year, month: p.month, day: p.day, hour: 0, minute: 0, second: 0 }, zone);
}

/**
 * Apple Core Data / CFAbsoluteTime epoch is 2001-01-01T00:00:00Z, which
 * is 978307200 seconds after the Unix epoch. NoteStore.sqlite stores
 * timestamps as CFAbsoluteTime (seconds, often fractional). This helper
 * converts to unix-ms.
 *
 * Inverse: `(unixMs - 978307200000) / 1000`. Don't write the inverse
 * inline either — extend this module.
 */
const CORE_DATA_EPOCH_MS = 978307200000;

export function coreDataToMs(coreDataSeconds: number): number {
  if (!Number.isFinite(coreDataSeconds)) return 0;
  return Math.round(coreDataSeconds * 1000) + CORE_DATA_EPOCH_MS;
}

/** Unix ms of the next local midnight strictly after `nowMs`. */
export function localMidnightMs(nowMs: number, tz?: string): number {
  const zone = tz ?? defaultTz();
  const p = partsInTz(nowMs, zone);
  // Add a day in wall-clock terms; let DST normalize via wallClockToMs.
  return wallClockToMs(
    {
      year: p.year,
      month: p.month,
      day: p.day + 1,
      hour: 0,
      minute: 0,
      second: 0,
    },
    zone,
  );
}

/**
 * Unix ms of midnight at the start of an ISO calendar date (`YYYY-MM-DD`) in
 * the given IANA zone: the ordering instant of an all-day event. A null or
 * unknown zone falls back to UTC, so a date never moves with the Mac's zone.
 */
export function zonedMidnightMs(date: string, tz: string | null): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) throw new RangeError(`invalid date: ${date}`);
  const parts = {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: 0,
    minute: 0,
    second: 0,
  };
  if (tz !== null) {
    try {
      return wallClockToMs(parts, tz);
    } catch (err) {
      if (!(err instanceof RangeError)) throw err;
    }
  }
  return Date.UTC(parts.year, parts.month - 1, parts.day);
}

/** Viewer civil date, independent of the machine's current zone. */
export function civilDateAt(ms: number, zone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(ms));
  const part = (kind: string): string => parts.find((p) => p.type === kind)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** Validates a date-only provider value and returns its next civil date. */
export function nextCivilDate(date: string): string | null {
  try {
    return dateOfAllDayKey(allDayKey(date) + 86_400_000);
  } catch {
    return null;
  }
}

/**
 * The all-day key range matching instant bounds by START DATE only
 * (fix-all-day-calendar-dates): an all-day record passes when local midnight
 * of its start date in `zone` lies in `[from, to)`, as a timed record passes
 * when its start instant does. Each bound becomes the first date that starts
 * at or after it, and then that date's key, so the range can be compared with
 * stored keys in SQL. A bound is a date's start when the millisecond before it
 * falls on an earlier date: right even where clocks skip midnight (a DST gap,
 * America/Santiago), whose missing 00:00 zonedMidnightMs resolves into the
 * previous day.
 */
export function allDayKeyBounds(
  bounds: { from?: number | undefined; to?: number | undefined },
  zone: string,
): { from?: number; to?: number } {
  const ceilDate = (ms: number): string => {
    const date = civilDateAt(ms, zone);
    return civilDateAt(ms - 1, zone) !== date ? date : nextCivilDate(date)!;
  };
  const out: { from?: number; to?: number } = {};
  if (bounds.from !== undefined) out.from = allDayKey(ceilDate(bounds.from));
  if (bounds.to !== undefined) out.to = allDayKey(ceilDate(bounds.to));
  return out;
}
