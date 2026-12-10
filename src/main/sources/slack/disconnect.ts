import { readdirSync, rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { forgetSlackStore, slackAccount, slackAccounts, slackStoreIds } from '../../../db/slack/slackAccounts.js';
import { deleteSlackEmoji } from '../../../db/slack/slackEmoji.js';
import { slackCleanupPage } from '../../../db/slack/slackFiles.js';
import { sourceFilesRoot } from '../../env.js';
import { removeSlackEmojiAccount } from '../../storage/slackEmojiStore.js';
import { cleanupSlackFiles } from '../../storage/slackFileStore.js';
import { settleBounded } from '../context.js';
import type { SourceModule } from '../module.js';
import type { SlackRuntime } from './runtime.js';
import { SIGN_IN_SLOT, slot, filesSlot, emojiSlot, slackEmojiDir } from './runtime.js';
export function createSlackDisconnect(r: SlackRuntime) {
  const { runs, db, storesRoot, storeDir } = r;
  /** Boot, after pending deletions: work folders no account holds (a crash mid-release) are removed. */
  const afterReplay: NonNullable<SourceModule['afterReplay']> = async () => {
    const d = db();
    let names: string[] = [];
    try {
      names = readdirSync(storesRoot());
    } catch {
      return;
    }
    for (const name of names) {
      if (slackStoreIds(d).has(name)) continue;
      rmSync(join(storesRoot(), name), { recursive: true, force: true });
      await new Promise<void>((r) => setImmediate(r));
    }
  };
  const stop: NonNullable<SourceModule['stop']> = async () => {
    runs.abort(SIGN_IN_SLOT);
    await settleBounded(runs.running(SIGN_IN_SLOT));
  };
  const retention: SourceModule['retention'] = {
    async quiesce(accountId) {
      const prefix = accountId === undefined ? 'slack:' : slot(accountId);
      runs.abortPrefix(prefix);
      if (accountId !== undefined) {
        runs.abort(filesSlot(accountId));
        runs.abort(emojiSlot(accountId));
      }
      for (const key of [
        ...runs.keys(prefix),
        ...(accountId !== undefined ? [...runs.keys(filesSlot(accountId)), ...runs.keys(emojiSlot(accountId))] : []),
      ])
        await settleBounded(runs.running(key));
    },
    /**
     * In both modes: delete the workspace's work folder. Slack's site data in the Brief-owned browser goes with the
     * browser session's own Disconnect (add-browser-session-sources D11). Retained records live only in brief.db and
     * source-files.
     */
    async release(_mode, _replay, scope) {
      const d = db();
      const ids = scope.allAccounts ? slackAccounts(d).map((a) => a.id) : scope.accountIds;
      for (const id of ids) {
        const row = slackAccount(d, id);
        if (row) await rm(storeDir(row.account_id), { recursive: true, force: true });
        forgetSlackStore(d, id);
      }
    },
    /**
     * Delete mode only. The account's custom emoji go with its data (add-slack-custom-emoji-images D7): the rows
     * first, which ends access through `brief-emoji:` at once, then the directory. A crash between the two leaves
     * files that no row names; boot's sweep removes them, and a replay runs this step again.
     */
    async cleanupFiles(accountId) {
      const d = db();
      deleteSlackEmoji(d, accountId);
      await removeSlackEmojiAccount(slackEmojiDir(), accountId);
      await cleanupSlackFiles(d, sourceFilesRoot('slack'), accountId);
      if (slackCleanupPage(d, accountId).length) throw new Error('file-cleanup-pending');
    },
  };
  return { afterReplay, stop, retention };
}
