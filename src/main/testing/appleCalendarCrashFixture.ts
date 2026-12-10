/** Test-only: the fake iCloud Calendar client the Apple Calendar crash child and its parent test share. */
import {
  createFakeIcloudCalendar,
  fakeCalendar,
  fakeEvent,
} from '../../connectors/apple-calendar/testing/fakeIcloudCalendar';

export const CRASH_ACCOUNT = 'crash@icloud.example';
export const CRASH_T0 = Date.UTC(2026, 8, 19, 12);
export const CRASH_EVENTS = 6;
const DAY = 86_400_000;

/** Six occurrences spread over consecutive days, so several slices carry records. */
export function crashCalendar() {
  return createFakeIcloudCalendar({
    account: CRASH_ACCOUNT,
    calendars: [fakeCalendar({ accountIdentifier: CRASH_ACCOUNT, accountTitle: 'iCloud' })],
    events: Array.from({ length: CRASH_EVENTS }, (_, i) =>
      fakeEvent({
        externalId: `ext-${i}`,
        eventIdentifier: `evt-${i}`,
        title: `Event ${i}`,
        sourceIdentifier: CRASH_ACCOUNT,
        startMs: CRASH_T0 + i * 31 * DAY,
      }),
    ),
  });
}
