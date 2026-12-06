export type GoogleContactsErrorCode =
  | 'google-contacts-permission-denied'
  | 'google-contacts-api-disabled'
  | 'google-contacts-sync-expired'
  | 'google-contacts-bad-page-token'
  | 'google-contacts-rate-limited'
  | 'google-contacts-unavailable'
  | 'google-contacts-invalid-response'
  | 'google-contacts-page-too-large'
  | 'google-contacts-page-stalled'
  | 'google-contacts-duplicate-key'
  | 'google-contacts-missing-sync-token';

/** Codes and HTTP status only: never include a Person, token or response body. */
export class GoogleContactsError extends Error {
  constructor(
    readonly code: GoogleContactsErrorCode,
    readonly status: number | null = null,
  ) {
    super(status === null ? code : `${code} (HTTP ${status})`);
    this.name = 'GoogleContactsError';
  }
}
