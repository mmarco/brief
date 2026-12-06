import { app } from 'electron';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { realpath } from 'node:fs/promises';
import type { Db } from '../../db/index';
import { getSourceAccount, getSourceConnection } from '../../db/source/sourceAccounts';
import type { ImessageExecutionContext } from '../workers/imessageSendWorker';
import { imessageStoreIdentity } from '../../shared/node/imessageStoreIdentity';
import { imessageChatDbPath, resolveImsgBinaryPath } from '../sources/imessage/module';

export interface ImessageContextPaths {
  region: string;
  chatDbPath: string;
  canonicalChatDbPath: string;
  binaryPath: string;
  draftFileRoot: string;
  fixture: boolean;
  stubPath: string;
}
function currentPaths(): ImessageContextPaths {
  return {
    region: phoneRegion(),
    chatDbPath: imessageChatDbPath(),
    canonicalChatDbPath: join(homedir(), 'Library', 'Messages', 'chat.db'),
    binaryPath: resolveImsgBinaryPath(),
    draftFileRoot: join(app.getPath('userData'), 'chat-draft-files'),
    fixture: process.env.BRIEF_IMESSAGE_FIXTURE === '1',
    stubPath: resolve(app.getAppPath(), 'seeds', 'imsg-fixture', 'imsg-stub.sh'),
  };
}

/** No filesystem scan or synchronous source-store read runs on main. */
export async function imessageSendContext(
  db: Db,
  accountId: string,
  paths = currentPaths(),
): Promise<ImessageExecutionContext> {
  const account = getSourceAccount(db, accountId);
  const connection = getSourceConnection(db, accountId);
  if (account.source !== 'imessage' || connection.enabled !== 1 || connection.phase !== 'idle')
    throw new Error('imessage-account-unavailable');
  let storeIdentity: string;
  if (paths.fixture) {
    if (account.account_key !== 'fixture:imsg-stub' || resolve(paths.binaryPath) !== resolve(paths.stubPath))
      throw new Error('imessage-send-fixture-binding');
    if ((await realpath(paths.binaryPath)) !== (await realpath(paths.stubPath)))
      throw new Error('imessage-send-fixture-binding');
    storeIdentity = 'fixture:imsg-stub';
  } else {
    const canonical = await realpath(paths.canonicalChatDbPath);
    if ((await realpath(paths.chatDbPath)) !== canonical || account.account_key !== 'messages-store:' + canonical)
      throw new Error('imessage-send-custom-store');
    storeIdentity = await imessageStoreIdentity(paths.chatDbPath);
  }
  const live = getSourceConnection(db, accountId);
  if (
    live.generation !== connection.generation ||
    live.enabled !== 1 ||
    live.phase !== 'idle' ||
    getSourceAccount(db, accountId).account_key !== account.account_key
  )
    throw new Error('imessage-send-stale');
  return {
    accountId,
    region: paths.region,
    accountGeneration: connection.generation,
    storeIdentity,
    chatDbPath: paths.chatDbPath,
    binaryPath: paths.binaryPath,
    draftFileRoot: paths.draftFileRoot,
    fixture: paths.fixture,
  };
}
import { phoneRegion } from '../env.js';
