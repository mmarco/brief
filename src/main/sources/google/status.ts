/**
 * The Google rows' status text and failure mappers (task 12.4): Gmail, Google
 * Calendar and Google Contacts share each Google account's sign-in, so they
 * share this module.
 */
export const GMAIL_NO_SAFE_STORAGE = 'Encrypted storage unavailable — Brief cannot keep Google tokens without it';
export const GMAIL_NOT_CONFIGURED =
  'Gmail not configured — set BRIEF_GMAIL_OAUTH_CLIENT_ID and BRIEF_GMAIL_OAUTH_CLIENT_SECRET in .env (see docs/BUILD.md → Google Cloud OAuth client)';
/** A packaged build has no `.env`: its client is built in (self-contained-mac-install D2) or absent. */
export const GMAIL_NOT_BUILT_IN =
  'This build of Brief has no Google sign-in configured. Rebuild it with a Google OAuth client.';

/** The unconfigured refusal for this build: `packaged` is a real package, not Brief-Dev.app (`!isDevBuild()`). */
export function gmailNotConfiguredText(packaged: boolean): string {
  return packaged ? GMAIL_NOT_BUILT_IN : GMAIL_NOT_CONFIGURED;
}

export function isGmailNotConfigured(message: string | undefined): boolean {
  return message === GMAIL_NOT_CONFIGURED || message === GMAIL_NOT_BUILT_IN;
}
export const CONTACTS_IMPORT_FAILED = 'Google Contacts import failed';
/** An enabled Google account whose credential is gone (revoked, expired, or never assigned). */
export const GOOGLE_ACCOUNT_NEEDS_RECONNECT = 'Google access expired or was revoked — reconnect this account';
/** One Google consent at a time (add-multiple-google-accounts). */
export const GOOGLE_SIGN_IN_IN_PROGRESS = 'A Google sign-in is already in progress. Finish or cancel it first.';

export type GmailFailure =
  | { kind: 'revoked'; message: string }
  | { kind: 'row'; status: 'permission-denied' | 'not-connected' | 'error'; message?: string; log?: string };

/**
 * How a Gmail failure shows on its account. A revoked credential stops that
 * Google account's three sources (the caller does that); consent declined or a timeout keeps
 * Google's text; a network outage says Brief retries at the next launch.
 * Error classes are matched by name, so a failure from the worker maps too.
 */
export function gmailFailure(err: unknown): GmailFailure {
  const name = (err as { name?: string } | null)?.name;
  const message = (err as Error | null)?.message ?? String(err);
  if (name === 'GmailAuthRevokedError') return { kind: 'revoked', message };
  if (name === 'GmailConsentDeclinedError') return { kind: 'row', status: 'permission-denied', message };
  if (name === 'GmailAuthCancelledError') return { kind: 'row', status: 'not-connected' };
  if (name === 'GmailAuthTimeoutError') return { kind: 'row', status: 'error', message };
  if (name === 'GogBinaryMissingError' || message === 'gmail-helper-missing')
    return {
      kind: 'row',
      status: 'error',
      message: 'Gmail helper is unavailable — repair the local helper installation and retry.',
      log: 'gmail-helper-missing',
    };
  if (name === 'GmailTransientError' || message === 'gmail-unavailable')
    return {
      kind: 'row',
      status: 'error',
      message: 'Gmail is temporarily unavailable — imported messages are kept; Brief will retry.',
      log: 'gmail-unavailable',
    };
  if (name === 'GmailRateLimitError' || message === 'gmail-rate-limited')
    return {
      kind: 'row',
      status: 'error',
      message: 'Google is limiting Gmail requests — imported messages are kept; Brief will retry.',
      log: 'gmail-rate-limited',
    };
  // undici surfaces network failures as TypeError('fetch failed') with the
  // system error under `cause`; any other TypeError is a bug, not an outage.
  const causeCode = (err as { cause?: { code?: unknown } }).cause?.code;
  const offline =
    (err instanceof TypeError && /fetch failed/i.test(message)) ||
    (typeof causeCode === 'string' &&
      /^(ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH)$/.test(causeCode));
  if (offline) return { kind: 'row', status: 'error', message: `Offline — will retry on next launch (${message})` };
  return { kind: 'row', status: 'error', message, log: message };
}

/**
 * How a Google Calendar failure shows on its Settings row. Pure, so the mapping
 * is tested without Electron. Codes cross the worker boundary inside the error
 * message (GoogleCalendarError names its code there), so the mapping reads the
 * message rather than the class. Only a revoked credential touches Gmail: every
 * other failure changes the Google Calendar row alone and keeps imported events.
 */
export type GoogleCalendarFailure =
  { kind: 'revoked' } | { kind: 'scope-missing' } | { kind: 'error'; message: string; logCode: string | null };

export function googleCalendarFailure(err: unknown): GoogleCalendarFailure {
  const name = (err as { name?: string } | null)?.name;
  const message = (err as Error | null)?.message ?? String(err);
  if (name === 'GmailAuthRevokedError') return { kind: 'revoked' };
  const code = /google-calendar-[a-z-]+/.exec(message)?.[0] ?? null;
  switch (code) {
    case 'google-calendar-permission-denied':
      return { kind: 'scope-missing' };
    case 'google-calendar-api-disabled':
      return {
        kind: 'error',
        logCode: code,
        message:
          "The Google Calendar API is not enabled for Brief's Google client — enable it (docs/BUILD.md → Google Cloud OAuth client)",
      };
    case 'google-calendar-account-mismatch':
      return {
        kind: 'error',
        logCode: code,
        message: 'The Google sign-in now belongs to a different account; imported events are kept',
      };
    case 'google-calendar-rate-limited':
      return {
        kind: 'error',
        logCode: code,
        message: 'Google is limiting requests — imported events are kept; Brief retries on next launch',
      };
    case 'google-calendar-unavailable':
      return {
        kind: 'error',
        logCode: code,
        message: 'Google Calendar unreachable — imported events are kept; Brief retries on next launch',
      };
    case 'google-calendar-too-many-calendars':
      return {
        kind: 'error',
        logCode: code,
        message: 'This Google account lists more calendars than Brief imports (100); nothing was truncated',
      };
    default:
      return {
        kind: 'error',
        logCode: code,
        message: code ? `Google Calendar import failed (${code})` : 'Google Calendar import failed',
      };
  }
}
