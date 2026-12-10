/**
 * The Apple Calendar acquisition seam (add-browser-session-sources D14, task 11.1). `runAppleCalendarSource` reads
 * Apple Calendar only through `IcloudCalendarReads`: the iCloud Calendar web app in the signed-in browser
 * (`createIcloudCalendarBrowserClient`, browser/client.ts). It gives the account's calendars, and the occurrences of a
 * date range with their details.
 *
 * The values are the mapper's existing input types (`RawCalendar`, `RawEvent`), so the payload, the mapper, the
 * connector's walk and its keep-and-mark completion pass do not change.
 */
import type { ItemFaultTally } from '../shared/itemGuard';
import type { SetAsideItem } from '../../source/itemErrors';
import type { RawCalendar, RawEvent } from './rawEvent.js';

/**
 * The occurrences of 1 range (make-source-imports-resilient 13.2). `setAside`: the occurrences that iCloud could not
 * give, each as 1 set-aside `event` with the key of `appleEventAsideKey`.
 */
export interface IcloudCalendarRange {
  events: RawEvent[];
  setAside: SetAsideItem[];
}

export interface IcloudCalendarReads {
  /** The signed-in Apple Account's address, lower case. */
  account(): Promise<string>;
  /** The event calendars of the account. */
  calendars(): Promise<RawCalendar[]>;
  /**
   * The occurrences in [startMs, endMs) of the calendars, each with its details. `tally`: the run's fault tally, which
   * counts the occurrences of all ranges of the run; without it the range has a tally of its own.
   */
  eventsInRange(
    startMs: number,
    endMs: number,
    calendarIds: readonly string[],
    o?: { tally?: ItemFaultTally },
  ): Promise<IcloudCalendarRange>;
}

/**
 * The set-aside key of 1 occurrence: its guid and the UTC day of its start (`YYYY-MM-DD`). The retry reads that day
 * (make-source-imports-resilient D6). `day` is null for an occurrence of another form whose start iCloud did not give in
 * a usable form: its guid still keeps its held record in the completion pass (review M5).
 */
export function appleEventAsideKey(guid: string, day: string | null): string {
  return JSON.stringify([guid, day]);
}

/**
 * The guid and the start of the day of a set-aside key, or null for a key of another form. `dayStart` is null for a key
 * with no day.
 */
export function parseAppleEventAsideKey(key: string): { guid: string; dayStart: number | null } | null {
  let parts: unknown;
  try {
    parts = JSON.parse(key);
  } catch {
    return null;
  }
  if (!Array.isArray(parts) || parts.length !== 2) return null;
  const [guid, day] = parts as unknown[];
  if (typeof guid !== 'string' || guid.length === 0) return null;
  if (day === null) return { guid, dayStart: null };
  if (typeof day !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  const dayStart = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(dayStart) ? { guid, dayStart } : null;
}
