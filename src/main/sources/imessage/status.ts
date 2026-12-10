/**
 * iMessage's own status text (task 12.4). A failed import sets no text here: the row and the chat notice read the sync
 * status and the failure catalog (make-source-imports-resilient D10, D11, 15.4).
 */
import { safeSyncError } from '../../sourceSyncErrors.js';

export const MESSAGES_NOT_SET_UP = 'iMessage not set up on this Mac';
export const RECONNECT_STORE = 'Reconnect Messages to import this store';

/**
 * Whether a failed import lost its permission to read the store. Worker errors carry only an allow-listed code, so
 * this keys on its category (in-process errors are classified the same way).
 */
export function importFailedPermission(err: unknown): boolean {
  return safeSyncError(err).category === 'permission';
}
