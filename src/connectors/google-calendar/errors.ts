/**
 * Google Calendar failure codes. Each is an observable state for the
 * connector row and the import, never an empty successful import. Messages
 * carry codes and HTTP statuses only: never tokens, event text or addresses.
 */
export type GoogleCalendarErrorCode =
  | 'google-calendar-calendar-unavailable'
  /** A calendar or a series master that answers 403 or 404: a definitive answer about that 1 calendar or series. */
  | 'google-calendar-calendar-refused'
  /** A first range read of 1 calendar that answers 400 (no page token). */
  | 'google-calendar-calendar-unreadable'
  /** A series master that answers 400, or whose answer has another form. */
  | 'google-calendar-series-unreadable'
  | 'google-calendar-sync-expired'
  | 'google-calendar-invalid-response'
  | 'google-calendar-rate-limited'
  | 'google-calendar-unavailable'
  | 'google-calendar-page-stalled'
  | 'google-calendar-bad-page-token'
  | 'google-calendar-too-many-calendars'
  | 'google-calendar-cancelled';

export class GoogleCalendarError extends Error {
  constructor(
    readonly code: GoogleCalendarErrorCode,
    readonly status: number | null = null,
  ) {
    super(status === null ? code : `${code} (HTTP ${status})`);
    this.name = 'GoogleCalendarError';
  }
}

export function invalidResponse(check: unknown): asserts check {
  if (!check) throw new GoogleCalendarError('google-calendar-invalid-response');
}
