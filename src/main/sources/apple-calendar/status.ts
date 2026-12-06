/**
 * How Apple Calendar shows on its Settings rows. Pure, so the mapping is
 * tested without Electron and without EventKit.
 *
 * Two things this file refuses to let the UI do:
 *   - report "connected, 0 events" for a refusal. EventKit answers a process
 *     without access with an empty list, so a denied or write-only grant must
 *     read as a permission state carrying the raw status, never as an empty
 *     calendar (docs/designs/calendar-data.md, Findings).
 *   - present an account the user has not connected as importing. A macOS
 *     grant and legacy Content rows mean "Reimport Calendar", not "connected".
 */
import type { PermissionState } from '../../../shared/web/types.js';
import { NATIVE_BINDING_UNAVAILABLE } from '../status.js';

export const CALENDAR_ACCOUNT_UNAVAILABLE =
  'This calendar account is not on this Mac right now; imported events are kept';
export const CALENDAR_EMPTY_READ =
  'Calendar returned no events at all, so nothing was changed; Brief retries on next launch';
export const CALENDAR_READ_FAILED = 'Reading Calendar failed — imported events are kept; Brief retries on next launch';
export const CALENDAR_IMPORT_FAILED = 'Calendar import failed';

export type CalendarAccessStatus = 'fullAccess' | 'writeOnly' | 'denied' | 'restricted' | 'notDetermined';

export type AppleCalendarFailure =
  | { kind: 'access'; status: CalendarAccessStatus; message: string }
  | { kind: 'account-unavailable'; message: string }
  | { kind: 'error'; logCode: string | null; message: string };

/** Why a run stopped, as its Settings row should say it. */
export function appleCalendarFailure(err: unknown): AppleCalendarFailure {
  const message = (err as Error | null)?.message ?? String(err);
  const fields = err !== null && typeof err === 'object' ? (err as { code?: unknown; detail?: unknown }) : {};
  // A worker error carries the allow-listed code and the status as a separate
  // enum field; an in-process error still names both in its message.
  const code =
    (typeof fields.code === 'string' && fields.code.startsWith('apple-calendar-') ? fields.code : null) ??
    /apple-calendar-[a-z-]+/.exec(message)?.[0] ??
    null;
  switch (code) {
    case 'apple-calendar-access-denied': {
      const parsed = /\((\w+)\)/.exec(message)?.[1];
      const status = isAccessStatus(fields.detail) ? fields.detail : isAccessStatus(parsed) ? parsed : 'notDetermined';
      return { kind: 'access', status, message: calendarAccessMessage(status) };
    }
    case 'apple-calendar-account-unavailable':
      return { kind: 'account-unavailable', message: CALENDAR_ACCOUNT_UNAVAILABLE };
    case 'apple-calendar-binding-unavailable':
      return { kind: 'error', logCode: code, message: NATIVE_BINDING_UNAVAILABLE };
    case 'apple-calendar-empty-read':
      return { kind: 'error', logCode: code, message: CALENDAR_EMPTY_READ };
    case 'apple-calendar-read-failed':
      return { kind: 'error', logCode: code, message: CALENDAR_READ_FAILED };
    default:
      return {
        kind: 'error',
        logCode: code,
        message: code ? `${CALENDAR_IMPORT_FAILED} (${code})` : CALENDAR_IMPORT_FAILED,
      };
  }
}

function isAccessStatus(value: unknown): value is CalendarAccessStatus {
  return (
    value === 'fullAccess' ||
    value === 'writeOnly' ||
    value === 'denied' ||
    value === 'restricted' ||
    value === 'notDetermined'
  );
}

/**
 * The one text for each Calendar access state (task 12.4 merged two sets): the
 * Connect prompt's result and a resume or scheduled check that finds access
 * missing say the same thing, and each says what to change.
 */
export function calendarAccessMessage(status: CalendarAccessStatus): string {
  switch (status) {
    case 'fullAccess':
      return 'Calendar access is granted.';
    case 'writeOnly':
      return 'Brief can add events but not read them. Allow Full Access in System Settings.';
    case 'denied':
      return 'Calendar access is denied. Allow Full Access in System Settings.';
    case 'restricted':
      return 'Calendar access is restricted on this Mac.';
    case 'notDetermined':
      return 'Calendar access has not been granted to this build of Brief. Click Reconnect and choose Full Access.';
  }
}

export const NO_CALENDAR_ACCOUNT_READABLE = 'No calendar account on this Mac could be read';

/**
 * Whether `text` is one of the reasons a Calendar Connect can refuse with
 * (task 14.10). The Content e2e asserts a refusal with it, so the spec and the
 * texts cannot drift apart again: its old pattern knew only some of them, and
 * a Mac whose EventKit state produced another (write-only access, no readable
 * account, an empty read) failed the spec with a perfectly good reason.
 */
export function isCalendarRefusalReason(text: string | undefined): boolean {
  if (!text) return false;
  const exact = [
    NATIVE_BINDING_UNAVAILABLE,
    NO_CALENDAR_ACCOUNT_READABLE,
    CALENDAR_ACCOUNT_UNAVAILABLE,
    CALENDAR_EMPTY_READ,
    CALENDAR_READ_FAILED,
    CALENDAR_IMPORT_FAILED,
    ...(['writeOnly', 'denied', 'restricted', 'notDetermined'] as const).map(calendarAccessMessage),
  ];
  return exact.includes(text) || /^Calendar import failed \(apple-calendar-[a-z-]+\)$/.test(text);
}

export type AppleCalendarRowState =
  | 'connected'
  | 'importing'
  | 'interrupted'
  | 'available'
  | 'disconnected-retained'
  | 'cleanup-pending'
  | 'permission-denied'
  | 'account-missing';

export interface AppleCalendarRowFacts {
  /** This launch's EventKit store still exposes the account. */
  present: boolean;
  enabled: boolean;
  /** The account's cleanup is still running: it cannot be reconnected yet. */
  deleting: boolean;
  /** An import is running for this account right now. */
  running: boolean;
  /** Its first walk has covered the whole window at least once. */
  firstWalkComplete: boolean;
  /** Any occurrence stored for this account. */
  hasRecords: boolean;
  access: CalendarAccessStatus;
}

/**
 * One account's row state. Order matters: a refusal outranks everything (it is
 * why nothing is importing), then cleanup, then the account's own state.
 */
export function appleCalendarRowState(facts: AppleCalendarRowFacts): AppleCalendarRowState {
  if (facts.deleting) return 'cleanup-pending';
  if (facts.access !== 'fullAccess') return 'permission-denied';
  if (!facts.present) return facts.hasRecords ? 'account-missing' : 'account-missing';
  if (!facts.enabled) {
    return facts.hasRecords ? 'disconnected-retained' : 'available';
  }
  if (facts.running) return 'importing';
  return facts.firstWalkComplete ? 'connected' : 'interrupted';
}

/** The permission preference Brief stores for the Calendars TCC category. */
export function calendarPermissionState(status: CalendarAccessStatus): PermissionState {
  switch (status) {
    case 'fullAccess':
      return 'granted';
    case 'denied':
    case 'restricted':
    case 'writeOnly':
      return 'denied';
    case 'notDetermined':
      return 'unprompted';
  }
}
