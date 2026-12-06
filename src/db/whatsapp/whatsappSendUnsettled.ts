import type { Db } from '../index';
import { stmt } from '../statements';

/**
 * Whether Brief's own send of this native message is still unsettled (uploading, sending, uncertain, or a settled
 * result not yet synchronized): Delete from Brief's helper erase waits (erase-helper-cached-records), so a send's
 * recovery evidence is never touched while it may still be needed.
 */
export function whatsappSendUnsettledFor(db: Db, accountId: string, nativeMessageId: string): boolean {
  return !!stmt(
    db,
    `SELECT 1 FROM whatsapp_send_operations o JOIN whatsapp_send_batches b ON b.id=o.batch_id
     WHERE b.account_id=? AND o.native_message_id=?
       AND (o.state IN ('uploading','sending','uncertain') OR o.synchronization_pending=1)
     LIMIT 1`,
  ).get(accountId, nativeMessageId);
}
