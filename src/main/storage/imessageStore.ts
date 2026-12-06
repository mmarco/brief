/**
 * The iMessage account key for the Messages store this launch reads. It
 * resolves the file on disk, so it lives in main and the key is passed into
 * `src/db` (refactor-reliability-foundation task 10.1).
 */
import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { IMESSAGE_FIXTURE_STORE } from '../../db/imessage/imessageAccounts';

/** `messages-store:` plus the canonical chat.db path the helper reads. */
export function imessageStoreKey(chatDbPath: string, fixture = false): string {
  if (fixture) return IMESSAGE_FIXTURE_STORE;
  const absolute = resolve(chatDbPath);
  return 'messages-store:' + (existsSync(absolute) ? realpathSync(absolute) : absolute);
}
