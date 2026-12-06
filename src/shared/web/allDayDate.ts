/**
 * The all-day date key (fix-all-day-calendar-dates): THE one owner of how an
 * all-day calendar occurrence's date becomes its ordering key and back.
 *
 * An all-day occurrence is a range of civil dates, never an instant. Its
 * `timestamp` is its start date written as UTC midnight of that date, so it
 * orders and bounds like any other record while no time zone (the Mac's, a
 * trip's or the calendar's) can move it. The key is never presented or
 * compared as a moment in time: readers that know a record is all-day turn it
 * back into its date with `dateOfAllDayKey`.
 *
 * gstack-shortcut(dec-allday-sort-utc): in newest-first lists an all-day record
 * sorts at UTC midnight of its date, up to 14 hours from local midnight among
 * timed records. Its date and its date filtering are exact; an indexable,
 * cursor-stable key was worth that looser interleaving.
 *
 * Pure and renderer-safe (no node:, no Electron imports).
 */

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The key of a `YYYY-MM-DD` date; throws on a malformed or impossible date. */
export function allDayKey(date: string): number {
  const match = DATE.exec(date);
  if (!match) throw new RangeError(`invalid all-day date: ${date}`);
  // setUTCFullYear, not Date.UTC: Date.UTC reads years 0-99 as 1900-1999.
  const key = new Date(0).setUTCFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (!Number.isFinite(key) || dateOfAllDayKey(key) !== date) throw new RangeError(`invalid all-day date: ${date}`);
  return key;
}

/** The `YYYY-MM-DD` date a key encodes. */
export function dateOfAllDayKey(key: number): string {
  return new Date(key).toISOString().slice(0, 10);
}
