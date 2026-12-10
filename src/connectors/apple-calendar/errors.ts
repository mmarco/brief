/**
 * Apple Calendar failure codes. Each is an observable state for the account
 * and the import, never an empty successful import: an account without
 * calendars or a failed read must not read as "connected, 0 events"
 * (docs/designs/calendar-data.md, Findings). Messages carry the code and the
 * failed read's own message: never event text, titles or addresses.
 */
export type AppleCalendarErrorCode = 'apple-calendar-account-unavailable' | 'apple-calendar-read-failed';

export class AppleCalendarSourceError extends Error {
  constructor(
    readonly code: AppleCalendarErrorCode,
    readonly detail: string | null = null,
  ) {
    super(detail === null ? code : `${code} (${detail})`);
    this.name = 'AppleCalendarSourceError';
  }
}
