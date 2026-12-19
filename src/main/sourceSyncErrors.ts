import { safeGmailDiagnostic, type GmailFailureDiagnostic } from '../shared/node/gmailDiagnostics';
import type { ComposeErrorCode } from '../shared/web/gmailCompose';
import {
  failureCategory,
  failureScope,
  isFailureCode,
  type FailureScope,
  type SyncErrorCategory,
} from '../shared/web/sourceFailureCodes';

export type { FailureScope, SyncErrorCategory } from '../shared/web/sourceFailureCodes';

export interface SafeSyncError {
  category: SyncErrorCategory;
  /** What the failure concerns, from the shared code table (make-source-imports-resilient D1). */
  scope: FailureScope;
  code: string;
  name: string;
  message: string;
  retryAfterMs: number | null;
  /** Where the error came from in Brief's code, for the log only (see errorOrigin). */
  origin: ErrorOrigin;
  gmailDiagnostic?: GmailFailureDiagnostic;
  recoveryOperation?: string;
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

/**
 * The log line of a file drain that ended with `error`: a drain that a quit, a Cancel or a Disconnect aborted is
 * cancelled, not failed. Holds the safe code only.
 */
export function drainEndLine(label: string, error: unknown): { level: 'log' | 'warn'; line: string } {
  return safeSyncError(error).category === 'cancelled'
    ? { level: 'log', line: `[${label}] file drain cancelled` }
    : { level: 'warn', line: `[${label}] file drain failed ${describeSyncError(error)}` };
}

/** Writes `drainEndLine` to the console. */
export function logDrainEnd(label: string, error: unknown): void {
  const { level, line } = drainEndLine(label, error);
  console[level](line);
}

/** Every compose code; a `Record` so the type names a code missing here. */
const COMPOSE_CODES: Record<ComposeErrorCode, true> = {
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
 * code keeps it.
 */
export function composeErrorCode(error: unknown): ComposeErrorCode {
  if (error === null || typeof error !== 'object') return 'helper-unavailable';
  const { name, code, status } = error as Record<string, unknown>;
  if (isComposeErrorCode(code)) return code;
  if (name === 'GmailRateLimitError') return 'rate-limited';
  if (name === 'GmailApiError') {
    if (status === 404) return 'draft-gone';
    if (status === 429) return 'rate-limited';
  }
  // An unparseable reply, any other status or anything unknown.
  return 'helper-unavailable';
}

const SAFE_NAMES = new Set([
  'AbortError',
  'GmailRateLimitError',
  'GmailHistoryExpiredError',
  'GmailApiError',
  'GoogleCalendarError',
  'GoogleContactsError',
  'GoogleDriveError',
  'AppleCalendarSourceError',
  'SourceContractError',
  'ImsgProcessError',
  'ImsgTimeoutError',
  'WhatsappError',
  'WhatsappStoreError',
  'SlackError',
  'OutlookGraphError',
  'BrowserSignInNeededError',
  'BrowserNeedsUpdateError',
  'SourceItemError',
  'SourceOutageError',
]);
/** Read only to pick the fixed code; the text itself never leaves this function. */
const PERMISSION_TEXT =
  /EACCES|EPERM|operation not permitted|permission denied|authori[sz]ation denied|not authori[sz]ed|access denied/i;

export function safeSyncError(error: unknown): SafeSyncError {
  const object = error !== null && typeof error === 'object' ? (error as Record<string, unknown>) : {};
  const name = typeof object.name === 'string' && SAFE_NAMES.has(object.name) ? object.name : 'Error';
  const rawCode = object.code;
  const driveCode = name === 'GoogleDriveError' && typeof rawCode === 'string' ? `google-drive-${rawCode}` : null;
  const code =
    name === 'GmailRateLimitError'
      ? 'gmail-rate-limited'
      : driveCode && isFailureCode(driveCode)
        ? driveCode
        : typeof rawCode === 'string' && isFailureCode(rawCode)
          ? rawCode
          : typeof object.message === 'string' && isFailureCode(object.message)
            ? object.message
            : typeof object.message === 'string' && PERMISSION_TEXT.test(object.message)
              ? 'permission-denied'
              : 'source-check-failed';
  // The category and the scope come from the shared code table; an abort is cancelled whatever its code.
  const category: SyncErrorCategory = name === 'AbortError' ? 'cancelled' : failureCategory(code);
  const scope = failureScope(code);
  const retryAfterMs =
    typeof object.retryAfterMs === 'number' &&
    Number.isFinite(object.retryAfterMs) &&
    object.retryAfterMs >= 0 &&
    object.retryAfterMs <= 86_400_000
      ? object.retryAfterMs
      : null;
  const gmailDiagnostic = safeGmailDiagnostic(object.gmailDiagnostic);
  const recoveryOperation =
    code === 'source-needs-update' &&
    typeof object.recoveryOperation === 'string' &&
    /^[A-Za-z][\w.-]{0,63}$/.test(object.recoveryOperation)
      ? object.recoveryOperation
      : code === 'source-needs-update' &&
          typeof object.where === 'string' &&
          /^[A-Za-z][\w.-]{0,63}$/.test(object.where)
        ? object.where
        : undefined;
  return {
    category,
    scope,
    code,
    name,
    message: code,
    retryAfterMs,
    origin: errorOrigin(error),
    ...(gmailDiagnostic ? { gmailDiagnostic } : {}),
    ...(recoveryOperation ? { recoveryOperation } : {}),
  };
}
