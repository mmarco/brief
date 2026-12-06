/**
 * Status text and rules shared by more than one source (task 12.4). Each
 * source's own strings and failure mappers live in its `<id>/status.ts`; every
 * user-facing status string is owned by one of these modules.
 */

/** Shown when a source's earlier deletion has not finished yet. */
export const CLEANUP_PENDING_MSG = 'Imported data is still being deleted; Brief will retry.';
export const NATIVE_BINDING_UNAVAILABLE = 'Native binding unavailable; rebuild required.';
/** Apple Mail, Apple Notes and iMessage read their stores under Full Disk Access. */
export const FULL_DISK_ACCESS_REQUIRED = 'Full Disk Access required';
/** A store-wide Apple source (Mail, Notes) whose import the user cancelled. */
export const STORE_IMPORT_CANCELLED = 'Import cancelled; automatic checks paused until Reimport; imported records kept';
/** A Google Calendar or Google Contacts import the user cancelled mid-way. */
export const IMPORT_PAUSED = 'Import paused — click Connect to resume';

/**
 * The one rule for reading a failure as a macOS permission problem: a POSIX
 * EPERM/EACCES from a protected store, or a message saying access was denied
 * or a permission is missing. It unions the four variants the sources used
 * before (task 12.4), so a failure one source read as a permission problem
 * reads the same everywhere.
 */
export function isPermissionFailure(error: unknown): boolean {
  return /EPERM|EACCES|denied|permission/i.test(String(error));
}

/** A failure's row: permission-denied when the rule says so, else error, with the given text. */
export function failureRow(
  error: unknown,
  message: string,
): { status: 'permission-denied' | 'error'; message: string } {
  return { status: isPermissionFailure(error) ? 'permission-denied' : 'error', message };
}
