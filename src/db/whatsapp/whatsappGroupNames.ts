/** Group chat names beside source records (fix-whatsapp-group-names); never a record revision. */
import type { Db } from '../index';
import { getSourceConnection } from '../source/sourceAccounts';
import { whatsappStoreFor, type WhatsappSourceAccount } from './whatsappAccounts';
import { requireSource } from '../../source/contract';

/** A group chat's subject as wacli's groups row holds it; null when blank or missing. */
export interface WhatsappGroupName {
  jid: string;
  name: string | null;
}

/** The chat-preference fence: the account's current generation and helper store, and a run not aborted. */
function fenced(db: Db, account: WhatsappSourceAccount, epoch: string, aborted: boolean, write: () => void): void {
  db.transaction(() => {
    const connection = getSourceConnection(db, account.id);
    requireSource(
      !aborted &&
        connection.enabled &&
        connection.generation === account.generation &&
        whatsappStoreFor(db, account.id)?.store_epoch === epoch,
      'stale-whatsapp-request',
    );
    write();
  }).immediate();
}

/** A held group chat takes its subject; a row with no subject changes nothing (absence is not a rename). */
export function publishWhatsappGroupNames(
  db: Db,
  account: WhatsappSourceAccount,
  epoch: string,
  rows: readonly WhatsappGroupName[],
  aborted = false,
): void {
  fenced(db, account, epoch, aborted, () => {
    const update = db.prepare(
      "UPDATE whatsapp_chats SET name=? WHERE account_id=? AND chat_jid=? AND kind='group' AND name IS NOT ?",
    );
    for (const row of rows) {
      const name = row.name?.trim();
      if (name) update.run(name, account.id, row.jid, name);
    }
  });
}

/** After the pages: a group chat still named by its own JID has no subject, so it is unnamed. */
export function clearWhatsappGroupJidNames(
  db: Db,
  account: WhatsappSourceAccount,
  epoch: string,
  aborted = false,
): void {
  fenced(db, account, epoch, aborted, () => {
    db.prepare("UPDATE whatsapp_chats SET name='' WHERE account_id=? AND kind='group' AND name=chat_jid").run(
      account.id,
    );
  });
}
