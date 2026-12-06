import { safeGmailDiagnostic, type GmailFailureDiagnostic } from '../shared/node/gmailDiagnostics';
import type { CalendarAccessStatus } from './sources/apple-calendar/status';
import type { ComposeErrorCode } from '../shared/web/gmailCompose';

/** Codes crossing worker IPC are fixed-shape diagnostics, never raw provider text. */
export type SyncErrorCategory =
  'transient' | 'rate-limited' | 'permission' | 'credential' | 'unavailable' | 'cancelled' | 'invalid-source';
export interface SafeSyncError {
  category: SyncErrorCategory;
  code: string;
  name: string;
  message: string;
  retryAfterMs: number | null;
  /** A known enum only (EventKit authorization status), never free text. */
  detail?: CalendarAccessStatus;
  /** Where the error came from in Brief's code, for the log only (see errorOrigin). */
  origin: ErrorOrigin;
  gmailDiagnostic?: GmailFailureDiagnostic;
}

/**
 * An error's class name as thrown and the first stack frame inside Brief's
 * own code (log-failure-origins D1). Code facts only: neither field is ever
 * built from the error's message, so no record text can reach the log here.
 */
export interface ErrorOrigin {
  className: string;
  /** `<path after /out/ or /src/>:<line>:<col>`, or `unknown`. */
  frame: string;
}

const IDENTIFIER = /^[A-Za-z_$][\w$]{0,63}$/;
const FRAME_MAX = 120;
/** A rendered frame: a build-relative path of plain path characters plus line and column. */
const SAFE_FRAME = /^[\w$.@+\/-]{1,100}:\d{1,7}:\d{1,7}$/;
/** Only so many stack lines are scanned; a frame inside Brief is near the top. */
const STACK_LINES = 60;
const STACK_LINE_MAX = 1_000;

/** Validate an origin someone else computed (the worker's error reply), or null. */
export function safeOrigin(value: unknown): ErrorOrigin | null {
  if (value === null || typeof value !== 'object') return null;
  const { className, frame } = value as Record<string, unknown>;
  if (typeof className !== 'string' || !IDENTIFIER.test(className)) return null;
  if (typeof frame !== 'string' || (frame !== 'unknown' && (frame.length > FRAME_MAX || !SAFE_FRAME.test(frame))))
    return null;
  return { className, frame };
}

/** The part of one stack line after `/out/` or `/src/`, with line and column, or null. */
function frameOf(line: string): string | null {
  if (line.length > STACK_LINE_MAX) return null;
  let rest = line.trim();
  if (!rest.startsWith('at ')) return null;
  rest = rest.slice(3);
  // `at fn (<location>)` or `at <location>`.
  if (rest.endsWith(')')) {
    const open = rest.lastIndexOf('(');
    if (open !== -1) rest = rest.slice(open + 1, -1);
  }
  const match = /^(.+):(\d+):(\d+)$/.exec(rest);
  if (!match) return null;
  const path = match[1]!.replaceAll('\\', '/').replace(/^file:\/\//, '');
  if (path.includes('/node_modules/')) return null;
  const cut = Math.max(path.lastIndexOf('/out/'), path.lastIndexOf('/src/'));
  if (cut === -1) return null;
  const frame = `${path.slice(cut + 5)}:${match[2]}:${match[3]}`.slice(0, FRAME_MAX);
  return SAFE_FRAME.test(frame) ? frame : null;
}

function classNameOf(object: Record<string, unknown>): string {
  const ctor = (object as { constructor?: unknown }).constructor;
  const ctorName = typeof ctor === 'function' ? ctor.name : undefined;
  // A plain object literal has no class of its own; its `name` says more than `Object`.
  if (typeof ctorName === 'string' && ctorName !== 'Object' && IDENTIFIER.test(ctorName)) return ctorName;
  return typeof object.name === 'string' && IDENTIFIER.test(object.name) ? object.name : 'Error';
}

/**
 * Where an error came from: its class and the first frame of its stack inside
 * Brief's build (`/out/`) or sources (`/src/`). An `origin` the error already
 * carries (rebuilt from a worker's reply) wins, so main logs the worker frame.
 */
export function errorOrigin(error: unknown): ErrorOrigin {
  if (error === null || typeof error !== 'object') return { className: 'Error', frame: 'unknown' };
  const object = error as Record<string, unknown>;
  const carried = safeOrigin(object.origin);
  if (carried) return carried;
  let frame = 'unknown';
  if (typeof object.stack === 'string') {
    const lines = object.stack.split('\n');
    // V8 heads a stack with `name: message`; skip as many lines as the message
    // spans so text inside the message can never pose as a frame.
    const skip = typeof object.message === 'string' ? object.message.split('\n').length : 1;
    for (const line of lines.slice(skip, skip + STACK_LINES)) {
      const found = frameOf(line);
      if (found) {
        frame = found;
        break;
      }
    }
  }
  return { className: classNameOf(object), frame };
}

/** A failure for a log line: the allowlisted code, then where it came from. */
export function describeSyncError(error: unknown): string {
  const { code, gmailDiagnostic } = safeSyncError(error);
  const { className, frame } = errorOrigin(error);
  return `${code} (${className} at ${frame})${gmailDiagnostic ? ` gmail=${JSON.stringify(gmailDiagnostic)}` : ''}`;
}

/** Every compose code; a `Record` so the type names a code missing here. */
const COMPOSE_CODES: Record<ComposeErrorCode, true> = {
  'compose-not-allowed': true,
  'draft-gone': true,
  'rate-limited': true,
  'helper-unavailable': true,
  'send-outcome-unknown': true,
  'reconnect-needed': true,
  'attachments-too-large': true,
  'invalid-address': true,
  'account-removed': true,
  'subject-required': true,
  'body-required': true,
  'attachments-invalid': true,
};

function isComposeErrorCode(value: unknown): value is ComposeErrorCode {
  return typeof value === 'string' && Object.hasOwn(COMPOSE_CODES, value);
}

/**
 * What a failed compose write means for the composer (add-gmail-compose).
 * Matched by class name and status, never by message, so it also reads an
 * error rebuilt from a worker reply. An error that already carries a compose
 * code (the writer's `GmailDraftInputError`, the service's own) keeps it.
 */
export function composeErrorCode(error: unknown): ComposeErrorCode {
  if (error === null || typeof error !== 'object') return 'helper-unavailable';
  const { name, code, status } = error as Record<string, unknown>;
  if (isComposeErrorCode(code)) return code;
  if (name === 'GmailAuthRevokedError') return 'reconnect-needed';
  if (name === 'GmailNotFoundError') return 'draft-gone';
  if (name === 'GmailRateLimitError') return 'rate-limited';
  if (name === 'GmailApiError') {
    if (status === 403) return 'compose-not-allowed';
    if (status === 404) return 'draft-gone';
    if (status === 429) return 'rate-limited';
    // A 401 from a single-spawn write (send, create, reply, forward) adds no code (ruling R16): the service
    // refreshes the token and offers Retry or Send again, as for any other helper failure.
  }
  // GogBinaryMissingError, GogProcessError, an unparseable reply, any other status or anything unknown.
  return 'helper-unavailable';
}

const SAFE_NAMES = new Set([
  'AbortError',
  'GmailAuthRevokedError',
  'GmailRateLimitError',
  'GmailTransientError',
  'GmailHistoryExpiredError',
  'GmailApiError',
  'GoogleCalendarError',
  'GoogleContactsError',
  'GoogleDriveError',
  'AppleCalendarSourceError',
  'SourceContractError',
  'ImsgProcessError',
  'ImsgTimeoutError',
  'GogProcessError',
  'GogBinaryMissingError',
  'WacliError',
  'WhatsappLinkLostError',
  'WhatsappStoreError',
  'SlacrawlError',
  'SlackSessionLostError',
  'SlackStoreError',
  'SlackSessionUnreadableError',
  'OutlookGraphError',
  'OutlookTokenExpiredError',
  'MicrosoftAuthError',
]);
const SAFE_CODES = new Set([
  'aborted',
  'gmail-helper-missing',
  'gmail-rate-limited',
  'gmail-unavailable',
  'permission-denied',
  'EACCES',
  'EPERM',
  'disabled-account',
  'stale-generation',
  'stale-mail-control',
  'stale-note-control',
  'stale-imessage-request',
  'mail-store-reimport-required',
  'notestore-reimport-required',
  'mail-account-unavailable',
  'note-account-unavailable',
  'contacts-unavailable',
  'contacts-authorization-incomplete',
  'contacts-snapshot-limit',
  'google-calendar-permission-denied',
  'google-calendar-api-disabled',
  'google-calendar-calendar-unavailable',
  'google-calendar-sync-expired',
  'google-calendar-invalid-response',
  'google-calendar-rate-limited',
  'google-calendar-unavailable',
  'google-calendar-page-stalled',
  'google-calendar-bad-page-token',
  'google-calendar-too-many-calendars',
  'google-calendar-cancelled',
  'apple-calendar-access-denied',
  'apple-calendar-binding-unavailable',
  'apple-calendar-account-unavailable',
  'google-contacts-permission-denied',
  'google-contacts-api-disabled',
  'google-contacts-sync-expired',
  'google-contacts-bad-page-token',
  'google-contacts-rate-limited',
  'google-contacts-unavailable',
  'google-contacts-invalid-response',
  'google-contacts-page-too-large',
  'google-contacts-page-stalled',
  'google-contacts-duplicate-key',
  'google-contacts-missing-sync-token',
  'google-contacts-account-mismatch',
  'google-drive-unavailable',
  'google-drive-rate-limited',
  'google-drive-permission-denied',
  'google-drive-api-disabled',
  'google-drive-invalid-response',
  'google-drive-page-expired',
  'google-drive-not-found',
  'google-drive-too-large',
  'google-drive-drives-page-stalled',
  'google-drive-page-stalled',
  'google-drive-uncommitted-delivery',
  'google-drive-missing-start-token',
  'google-drive-import-already-running',
  'google-drive-cancelled',
  'stale-google-drive-request',
  'invalid-google-drive-checkpoint',
  'google-calendar-account-mismatch',
  'google-calendar-import-already-running',
  'apple-calendar-read-failed',
  'apple-calendar-empty-read',
  'apple-calendar-cancelled',
  'apple-calendar-import-already-running',
  'apple-calendar-uncommitted-delivery',
  'gmail-account-mismatch',
  'gmail-history-page-limit',
  'gmail-import-already-running',
  'gmail-message-id-mismatch',
  'gmail-mime-complexity',
  'gmail-missing-internal-date',
  'gmail-not-initialized',
  'gmail-paused',
  'gmail-recovery-exhausted',
  'gmail-repeated-page',
  'gmail-uncommitted-delivery',
  'stale-gmail-request',
  'imessage-store-unavailable',
  'imessage-import-already-running',
  'imessage-invalid-date',
  'imessage-invalid-row',
  'imessage-out-of-range',
  'imessage-page-stalled',
  'imessage-uncommitted-delivery',
  'imessage-unexpected-order',
  'imessage-wrong-chat',
  'messages-not-set-up',
  'mail-import-failed',
  'mail-import-already-running',
  'mail-checkpoint-policy-changed',
  'mail-body-envelope-limit',
  'note-import-failed',
  'contacts-empty-unverified',
  'contacts-payload-mismatch',
  'contacts-cancelled',
  'contacts-account-mismatch',
  'account-mismatch',
  'stale-record-revision',
  // A run that reported no progress for the backfill progress deadline (refactoring-roadmap-2026-10 D9).
  'run-stalled',
  // WhatsApp (add-whatsapp-source): the helper and the pinned store schema.
  'whatsapp-link-lost',
  'whatsapp-not-linked',
  'whatsapp-unreachable',
  'whatsapp-store-locked',
  'whatsapp-helper-missing',
  'whatsapp-helper-failed',
  'whatsapp-helper-stalled',
  'whatsapp-helper-malformed',
  'whatsapp-schema-drift',
  'whatsapp-store-missing',
  'whatsapp-store-unreadable',
  'whatsapp-import-already-running',
  'whatsapp-uncommitted-delivery',
  'whatsapp-undelete-refused',
  'stale-whatsapp-request',
  'whatsapp-cancelled',
  // Slack (add-slack-source): the helper, the session, the pace and the pinned store schema.
  'slack-invalid-auth',
  'slack-rate-paused',
  'slack-offline',
  'slack-not-found',
  'slack-forbidden',
  'slack-file-gone',
  'slack-helper-missing',
  'slack-helper-failed',
  'slack-helper-stalled',
  'slack-helper-malformed',
  'slack-command-refused',
  'slack-schema-drift',
  'slack-store-missing',
  'slack-store-unreadable',
  'slack-import-already-running',
  'slack-cancelled',
  'slack-uncommitted-delivery',
  'stale-slack-request',
  'slack-session-missing',
  'slack-session-unreadable',
  'slack-file-not-downloadable',
  'slack-catalog-unavailable',
  'slack-cleanup-pending',
  // Obsidian (add-obsidian-source): a vault's access states and its check.
  'obsidian-permission-needed',
  'obsidian-vault-unavailable',
  'obsidian-vault-replaced',
  'obsidian-vault-unbound',
  'obsidian-account-disabled',
  'obsidian-check-already-running',
  'obsidian-cleanup-pending',
  'obsidian-account-conflict',
  // Outlook Mail (add-microsoft-outlook-mail): Graph, the Microsoft sign-in and the account's check. A
  // MicrosoftAuthError's AADSTS code is deliberately absent, so it logs as source-check-failed with its class.
  'outlook-mail-account-mismatch',
  'outlook-mail-token-expired',
  'outlook-mail-credential-rejected',
  'outlook-mail-token-rejected',
  'outlook-mail-rate-limited',
  'outlook-mail-unavailable',
  'outlook-mail-request-refused',
  'outlook-mail-invalid-response',
  'outlook-mail-body-fallback',
  'outlook-mail-repeated-page',
  'outlook-mail-delta-expired',
  'outlook-mail-missing-received-time',
  'outlook-mail-recovery-exhausted',
  'stale-outlook-mail-request',
  'outlook-mail-import-already-running',
  'outlook-mail-not-configured',
  'microsoft-sign-in-in-progress',
  'microsoft-consent-required',
  // Owned SQLite fault-injection trigger used by the isolated cleanup E2E.
  'fixture-cleanup-failed',
  // Gmail compose (add-gmail-compose): an error carrying one logs it.
  ...(Object.keys(COMPOSE_CODES) as ComposeErrorCode[]),
]);

/**
 * Provider network failures and 5xx after retries: the source is fine, the
 * path to it is not. A blocked row is never re-evaluated automatically, so
 * these back off instead (a Wi-Fi drop at wake must not stop a source).
 */
const TRANSIENT_UNAVAILABLE = new Set([
  'gmail-unavailable',
  'google-calendar-unavailable',
  'google-calendar-calendar-unavailable',
  'google-contacts-unavailable',
  'contacts-unavailable',
  'google-drive-unavailable',
  'whatsapp-unreachable',
  'whatsapp-store-locked',
  'whatsapp-helper-stalled',
  'slack-offline',
  'slack-helper-stalled',
  'outlook-mail-unavailable',
]);
/** A newer Reimport/Disconnect superseded this run's control or generation. */
const SUPERSEDED = new Set([
  'stale-mail-control',
  'stale-note-control',
  'stale-imessage-request',
  'stale-gmail-request',
  'stale-google-drive-request',
  'stale-generation',
  'stale-whatsapp-request',
  'stale-slack-request',
  'stale-outlook-mail-request',
]);
const ACCESS_DETAILS = new Set<string>(['fullAccess', 'writeOnly', 'denied', 'restricted', 'notDetermined']);
/** Read only to pick the fixed code; the text itself never leaves this function. */
const PERMISSION_TEXT =
  /EACCES|EPERM|operation not permitted|permission denied|authori[sz]ation denied|not authori[sz]ed|access denied/i;

export function safeSyncError(error: unknown): SafeSyncError {
  const object = error !== null && typeof error === 'object' ? (error as Record<string, unknown>) : {};
  const name = typeof object.name === 'string' && SAFE_NAMES.has(object.name) ? object.name : 'Error';
  const rawCode = object.code;
  const driveCode = name === 'GoogleDriveError' && typeof rawCode === 'string' ? `google-drive-${rawCode}` : null;
  const code =
    name === 'GogBinaryMissingError'
      ? 'gmail-helper-missing'
      : name === 'GmailRateLimitError'
        ? 'gmail-rate-limited'
        : name === 'GmailTransientError'
          ? 'gmail-unavailable'
          : driveCode && SAFE_CODES.has(driveCode)
            ? driveCode
            : typeof rawCode === 'string' && SAFE_CODES.has(rawCode)
              ? rawCode
              : typeof object.message === 'string' && SAFE_CODES.has(object.message)
                ? object.message
                : typeof object.message === 'string' && PERMISSION_TEXT.test(object.message)
                  ? 'permission-denied'
                  : 'source-check-failed';
  const category: SyncErrorCategory =
    name === 'AbortError' || code.includes('cancel') || code === 'aborted' || SUPERSEDED.has(code)
      ? 'cancelled'
      : name === 'GmailAuthRevokedError' ||
          code.includes('scope') ||
          code.includes('credential') ||
          code === 'whatsapp-link-lost' ||
          code === 'whatsapp-not-linked' ||
          code === 'slack-invalid-auth' ||
          code === 'slack-session-missing' ||
          code === 'slack-session-unreadable'
        ? 'credential'
        : name.includes('Permission') ||
            code === 'EACCES' ||
            code === 'EPERM' ||
            code.includes('permission') ||
            code.includes('access-denied') ||
            code.includes('authorization-incomplete')
          ? 'permission'
          : name === 'GmailRateLimitError' || code.includes('rate-limit') || code === 'slack-rate-paused'
            ? 'rate-limited'
            : TRANSIENT_UNAVAILABLE.has(code)
              ? 'transient'
              : code.includes('unavailable') ||
                  code.includes('reimport-required') ||
                  code.includes('api-disabled') ||
                  code === 'messages-not-set-up' ||
                  name === 'GogBinaryMissingError' ||
                  code === 'whatsapp-schema-drift' ||
                  code === 'whatsapp-helper-missing' ||
                  code === 'whatsapp-store-missing' ||
                  code === 'slack-schema-drift' ||
                  code === 'slack-helper-missing' ||
                  code === 'slack-store-missing'
                ? 'unavailable'
                : code.includes('invalid') || code.includes('malformed')
                  ? 'invalid-source'
                  : 'transient';
  const retryAfterMs =
    typeof object.retryAfterMs === 'number' &&
    Number.isFinite(object.retryAfterMs) &&
    object.retryAfterMs >= 0 &&
    object.retryAfterMs <= 86_400_000
      ? object.retryAfterMs
      : null;
  const detail =
    typeof object.detail === 'string' && ACCESS_DETAILS.has(object.detail)
      ? (object.detail as CalendarAccessStatus)
      : undefined;
  const gmailDiagnostic = safeGmailDiagnostic(object.gmailDiagnostic);
  return {
    category,
    code,
    name,
    message: name === 'GmailAuthRevokedError' ? 'Reconnect needed' : code,
    retryAfterMs,
    ...(detail ? { detail } : {}),
    origin: errorOrigin(error),
    ...(gmailDiagnostic ? { gmailDiagnostic } : {}),
  };
}
