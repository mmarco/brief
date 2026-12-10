/** Test-only: the in-memory Calendar source that the crash child and its parent test both use. */
import { fakeCalendarApi } from '../../connectors/google-calendar/testing/fakeCalendarApi';
import type { GcalEvent } from '../../connectors/google-calendar/source-mapper';

export const CRASH_ACCOUNT = 'me@example.com';
export const CRASH_T0 = Date.UTC(2026, 8, 19, 12);
export const CRASH_EVENTS = 6;
export function crashCalendarApi() {
  const iso = (ms: number) => new Date(ms).toISOString();
  const events: GcalEvent[] = Array.from({ length: CRASH_EVENTS }, (_, i) => ({
    id: `e${i}`,
    status: 'confirmed',
    updated: iso(CRASH_T0 - 86_400_000),
    summary: `Event ${i}`,
    start: { dateTime: iso(CRASH_T0 + i * 86_400_000) },
    end: { dateTime: iso(CRASH_T0 + i * 86_400_000 + 3_600_000) },
  }));
  return fakeCalendarApi({
    account: CRASH_ACCOUNT,
    calendars: [{ id: CRASH_ACCOUNT, summary: CRASH_ACCOUNT, timeZone: 'UTC', accessRole: 'owner', primary: true }],
    events: new Map([[CRASH_ACCOUNT, events]]),
    now: () => CRASH_T0,
    pageSize: 2,
  });
}
