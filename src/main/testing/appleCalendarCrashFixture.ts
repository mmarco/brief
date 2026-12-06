/** Test-only: the EventKit stub the Apple Calendar crash child and its parent test share. */
import { createFakeEventKit, fakeCalendar, fakeEvent } from '../../connectors/apple-calendar/testing/fakeEventKit';

export const CRASH_ACCOUNT = 'ICLOUD-CRASH';
export const CRASH_T0 = Date.UTC(2026, 8, 19, 12);
export const CRASH_EVENTS = 6;
const DAY = 86_400_000;

/** Six occurrences spread over consecutive days, so several slices carry records. */
export function crashEventKit() {
  return createFakeEventKit({
    calendars: [fakeCalendar({ accountIdentifier: CRASH_ACCOUNT, accountTitle: 'iCloud' })],
    events: Array.from({ length: CRASH_EVENTS }, (_, i) =>
      fakeEvent({
        externalId: `ext-${i}`,
        eventIdentifier: `evt-${i}`,
        title: `Event ${i}`,
        startMs: CRASH_T0 + i * 31 * DAY,
      }),
    ),
  });
}
