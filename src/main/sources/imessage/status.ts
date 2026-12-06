/** iMessage's own status text and failure mapping (task 12.4). */
import { safeSyncError } from '../../sourceSyncErrors.js';

export const MESSAGES_NOT_SET_UP = 'iMessage not set up on this Mac';
export const RECONNECT_STORE = 'Reconnect Messages to import this store';

/**
 * A failed import's row. Worker errors carry only an allow-listed code, so
 * the mapping keys on its category (in-process errors are classified the same
 * way): a permission failure shows its code, anything else the error's text.
 */
export function importFailure(err: unknown): { status: 'permission-denied' | 'error'; message: string } {
  const safe = safeSyncError(err);
  return safe.category === 'permission'
    ? { status: 'permission-denied', message: safe.code }
    : { status: 'error', message: (err as Error).message };
}
