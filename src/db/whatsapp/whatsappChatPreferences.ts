/** Native presentation preferences beside source records; never a record revision. */
import type { Db } from '../index';
import { getSourceConnection } from '../source/sourceAccounts';
import { whatsappStoreFor, type WhatsappSourceAccount } from './whatsappAccounts';
import type { WhatsappChatPreference } from '../../shared/node/whatsappChatPreferences';
import { requireSource } from '../../source/contract';

export function publishWhatsappChatPreferences(
  db: Db,
  account: WhatsappSourceAccount,
  epoch: string,
  rows: readonly WhatsappChatPreference[],
  now: number,
  aborted = false,
): void {
  db.transaction(() => {
    const connection = getSourceConnection(db, account.id);
    requireSource(
      !aborted &&
        connection.enabled &&
        connection.generation === account.generation &&
        whatsappStoreFor(db, account.id)?.store_epoch === epoch,
      'stale-whatsapp-request',
    );
    // Only a chat whose mute facts differ, or whose acquisition was never recorded, is written: an unchanged
    // chat keeps its row and its first preferences_acquired_at (readers only ask whether it is set).
    const update = db.prepare(
      `UPDATE whatsapp_chats SET mute_state=?,mute_until=?,preferences_acquired_at=? WHERE account_id=? AND chat_jid=?
       AND (mute_state IS NOT ? OR mute_until IS NOT ? OR preferences_acquired_at IS NULL)`,
    );
    for (const row of rows)
      if (row.state !== null) update.run(row.state, row.until, now, account.id, row.jid, row.state, row.until);
  }).immediate();
}
