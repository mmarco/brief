import { app } from 'electron';
import { join } from 'node:path';
import type { Db } from '../../db';
import { getSourceAccount, getSourceConnection } from '../../db/source/sourceAccounts';
import { whatsappStoreFor } from '../../db/whatsapp/whatsappAccounts';
import { whatsappStoresRoot } from '../sources/whatsapp/runtime';
import type { WhatsappExecutionContext } from '../workers/whatsappSendWorker';

/** Only live account bindings cross into the backfill worker; main adds the account's page (compose.ts). */
export function whatsappSendContext(db: Db, accountId: string): WhatsappExecutionContext {
  const account = getSourceAccount(db, accountId);
  const connection = getSourceConnection(db, accountId);
  const store = whatsappStoreFor(db, accountId);
  if (
    account.source !== 'whatsapp' ||
    !connection.enabled ||
    connection.phase !== 'idle' ||
    !store ||
    store.link_state !== 'linked' ||
    !store.own_jid
  )
    throw new Error('whatsapp-send-account-unavailable');
  return {
    accountId,
    accountJid: store.own_jid,
    accountGeneration: connection.generation,
    storeBinding: store.epoch,
    storeDir: join(whatsappStoresRoot(), store.account_id),
    draftFileRoot: join(app.getPath('userData'), 'chat-draft-files'),
  };
}
