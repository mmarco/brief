/**
 * Google Calendar failure codes. Each is an observable state for the
 * connector row and the import, never an empty successful import. Messages
 * carry codes and HTTP statuses only: never tokens, event text or addresses.
 */
export type GoogleCalendarErrorCode =
  | 'google-calendar-permission-denied'
  | 'google-calendar-api-disabled'
  | 'google-calendar-calendar-unavailable'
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
