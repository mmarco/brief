/**
 * Apple Calendar failure codes. Each is an observable state for the connector
 * row and the import, never an empty successful import — EventKit answers a
 * process without access with an empty list rather than an error, which is how
 * an orphaned grant once read as "connected, 0 events" for months
 * (docs/designs/calendar-data.md, Findings). Messages carry codes and the raw
 * EventKit status only: never event text, titles or addresses.
 */
export type AppleCalendarErrorCode =
  | 'apple-calendar-access-denied'
  | 'apple-calendar-binding-unavailable'
  | 'apple-calendar-account-unavailable'
  | 'apple-calendar-read-failed'
  | 'apple-calendar-cancelled';

export class AppleCalendarSourceError extends Error {
  constructor(
    readonly code: AppleCalendarErrorCode,
    readonly detail: string | null = null,
  ) {
    super(detail === null ? code : `${code} (${detail})`);
    this.name = 'AppleCalendarSourceError';
  }
}
