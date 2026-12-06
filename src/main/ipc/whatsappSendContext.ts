import { app } from 'electron';
import { join } from 'node:path';
import type { Db } from '../../db';
import { getSourceAccount, getSourceConnection } from '../../db/source/sourceAccounts';
import { whatsappStoreFor } from '../../db/whatsapp/whatsappAccounts';
import { resolveWacliBinaryPath, whatsappFixtureOn } from '../sources/whatsapp/binary';
import { whatsappStoresRoot } from '../sources/whatsapp/runtime';
import type { WhatsappExecutionContext } from '../workers/whatsappSendWorker';

/** Only authenticated, live account/store bindings cross into the backfill worker. */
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
  const fixtureEnv = whatsappFixtureOn()
    ? Object.fromEntries(
        Object.entries(process.env).filter(
          (entry): entry is [string, string] => /^WACLI_STUB_/.test(entry[0]) && typeof entry[1] === 'string',
        ),
      )
    : undefined;
  return {
    accountId,
    accountJid: store.own_jid,
    accountGeneration: connection.generation,
    storeBinding: store.store_epoch,
    storeDir: join(whatsappStoresRoot(), store.store_id),
    binaryPath: resolveWacliBinaryPath(),
    draftFileRoot: join(app.getPath('userData'), 'chat-draft-files'),
    ...(fixtureEnv ? { fixtureEnv } : {}),
  };
}
