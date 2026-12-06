import { fixtureHelperOptions } from '../devFixturePort.js';
/**
 * Delete from Brief's helper erase on the backfill worker (erase-helper-cached-records). Main names one purged message
 * (`helperEraseTarget`) and the account's helper context; this checks the target still names the account's current
 * store, then asks that account's own helper to erase the message from its local store, offline, under the account's
 * existing helper ownership: wacli's exclusive store lease (taken by `WacliClient` for every non-passive command) or the
 * Slack workspace's helper turn (D119). The helper re-reads its store and reports nothing left, or the call throws and
 * the purge stays pending. Nothing here contacts WhatsApp or Slack.
 */
import { basename } from 'node:path';
import type { Db } from '../../db/index.js';
import type { HelperEraseTarget } from '../../db/source/sourceRecordPurge.js';
import { whatsappStoreFor } from '../../db/whatsapp/whatsappAccounts.js';
import { whatsappSendUnsettledFor } from '../../db/whatsapp/whatsappSendUnsettled.js';
import { slackAccount } from '../../db/slack/slackAccounts.js';
import { WacliClient } from '../../connectors/whatsapp/wacli-client.js';
import { SlacrawlClient } from '../../connectors/slack/slacrawl-client.js';
import { runSlackHelperTurn } from '../slackWorkQueue.js';
import type { WhatsappExecutionContext } from './whatsappSendWorker.js';
import { createWhatsappStoreOwnership } from './whatsappWorkOwnership.js';

export interface WhatsappEraseWork {
  target: Extract<HelperEraseTarget, { source: 'whatsapp' }>;
  context: WhatsappExecutionContext;
}
export interface SlackEraseWork {
  target: Extract<HelperEraseTarget, { source: 'slack' }>;
  context: { accountId: string; storeDir: string; binaryPath: string; fixtureEnv?: Record<string, string> };
}
interface Options<C> {
  signal?: AbortSignal;
  /** Tests inject the helper. */
  client?: C;
}

export async function eraseWhatsappMessage(
  db: Db,
  work: WhatsappEraseWork,
  options: Options<Pick<WacliClient, 'eraseMessage'>> = {},
): Promise<{ erased: boolean }> {
  const { target, context } = work;
  const store = whatsappStoreFor(db, target.accountId);
  if (
    context.accountId !== target.accountId ||
    !store ||
    store.store_id !== target.storeId ||
    store.store_epoch !== context.storeBinding ||
    basename(context.storeDir) !== store.store_id
  )
    throw new Error('helper-erase-store-mismatch');
  // A send of this very message still being settled keeps its evidence: the erase waits for a later run.
  if (whatsappSendUnsettledFor(db, target.accountId, target.messageId)) throw new Error('whatsapp-send-unsettled');
  const client =
    options.client ??
    new WacliClient({
      ...fixtureHelperOptions('wacli'),
      binaryPath: context.binaryPath,
      storeDir: context.storeDir,
      ...(context.fixtureEnv ? { fixtureEnv: context.fixtureEnv } : {}),
      ownership: createWhatsappStoreOwnership(),
    });
  const result = await client.eraseMessage(
    {
      protocolVersion: 1,
      accountJid: context.accountJid,
      storeBinding: context.storeBinding,
      chatJid: target.chatJid,
      messageId: target.messageId,
    },
    options.signal ? { signal: options.signal } : {},
  );
  return { erased: result.erased };
}

export async function eraseSlackMessage(
  db: Db,
  work: SlackEraseWork,
  options: Options<Pick<SlacrawlClient, 'eraseMessage'>> = {},
): Promise<{ erased: boolean }> {
  const { target, context } = work;
  const row = slackAccount(db, target.accountId);
  if (
    context.accountId !== target.accountId ||
    !row ||
    row.store_id !== target.storeId ||
    basename(context.storeDir) !== row.store_id
  )
    throw new Error('helper-erase-store-mismatch');
  const client =
    options.client ??
    new SlacrawlClient({
      ...fixtureHelperOptions('slacrawl'),
      binaryPath: context.binaryPath,
      storeDir: context.storeDir,
      ...(context.fixtureEnv ? { fixtureEnv: context.fixtureEnv } : {}),
    });
  const signal = options.signal ?? new AbortController().signal;
  // One helper process per workspace at a time (D119): the erase takes the workspace's turn like any other command.
  const result = await runSlackHelperTurn(target.accountId, signal, () =>
    client.eraseMessage({ teamId: target.teamId, conversationId: target.conversationId, ts: target.ts }, { signal }),
  );
  return { erased: result.erased };
}
