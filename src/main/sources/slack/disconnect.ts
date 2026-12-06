import { fixtureHelperOptions } from '../../devFixturePort.js';
import { readdirSync, rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { getSourceAccount, getSourceConnection } from '../../../db/source/sourceAccounts.js';
import { retentionOperations } from '../../../db/source/sourceRetentionOperations.js';
import { forgetSlackStore, slackAccount, slackAccounts, slackStoreIds } from '../../../db/slack/slackAccounts.js';
import { deleteSlackEmoji } from '../../../db/slack/slackEmoji.js';
import { slackCleanupPage } from '../../../db/slack/slackFiles.js';
import { SlacrawlClient } from '../../../connectors/slack/slacrawl-client.js';
import { connectorStateDir, sourceFilesRoot } from '../../env.js';
import { removeSlackEmojiAccount } from '../../storage/slackEmojiStore.js';
import { cleanupSlackFiles } from '../../storage/slackFileStore.js';
import { settleBounded } from '../context.js';
import type { SourceModule } from '../module.js';
import {
  deleteSlackCredential,
  hasSlackCredential,
  loadSlackCredential,
  SlackSessionUnreadableError,
  sweepSlackCredentials,
} from './credential.js';
import type { SlackRuntime } from './runtime.js';
import { SIGN_IN_SLOT, slot, filesSlot, emojiSlot, slackEmojiDir } from './runtime.js';
export function createSlackDisconnect(r: SlackRuntime) {
  const {
    deps,
    runs,
    unreadable,
    origins,
    originRead,
    leftSignedIn,
    signoutUnreadable,
    signoutUnconfirmed,
    signingIn,
    db,
    storesRoot,
    storeDir,
    binaryPath,
    fixtureEnv,
  } = r;
  /** Disconnect's sign-out is best effort, bounded (D121). */
  const SIGNOUT_TIMEOUT_MS = 25_000;
  /**
   * Boot, after pending deletions: store directories no account holds (a crash mid-release, an abandoned
   * sign-in) and credential files of no enabled workspace (a sign-in that exited before enabling it) are removed.
   * A sign-in may run meanwhile (the window is open): what it keeps is asked again right before each removal,
   * in the same turn as it, and its half-written credential and scratch store are left for the next boot.
   */
  const afterReplay: NonNullable<SourceModule['afterReplay']> = async () => {
    const d = db();
    // Credentials of workspaces that import, or whose Disconnect is still pending (its release signs out with it).
    const keep = (): string[] => {
      const pending = new Set(
        retentionOperations(d)
          .filter((op) => op.source === 'slack')
          .flatMap((op) => (op.allAccounts ? slackAccounts(d).map((a) => a.id) : op.accountIds)),
      );
      return slackAccounts(d)
        .filter((a) => getSourceConnection(d, a.id).enabled || pending.has(a.id))
        .map((a) => a.account_key);
    };
    await sweepSlackCredentials(connectorStateDir(), keep, { signingIn });
    let names: string[] = [];
    try {
      names = readdirSync(storesRoot());
    } catch {
      return;
    }
    for (const name of names) {
      if (slackStoreIds(d).has(name) || (name.startsWith('.signin-') && signingIn())) continue;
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
     * D121, in both modes: sign Brief's own session out (best effort), forget
     * the credential and delete the helper store. A pasted session is the
     * user's browser session and is left signed in. Retained records live
     * only in brief.db and source-files.
     */
    async release(_mode, _replay, scope) {
      const d = db();
      const ids = scope.allAccounts ? slackAccounts(d).map((a) => a.id) : scope.accountIds;
      for (const id of ids) {
        const stored = getSourceAccount(d, id);
        const row = slackAccount(d, id);
        // Keep cannot release the only durable receipt before it has reached the profile journal.
        if (_mode === 'keep' && row && deps.mirrorSendReceipts)
          await deps.mirrorSendReceipts({ accountId: id, storeDir: storeDir(row.store_id) });
        // No credential file at all (a replay after it was forgotten): nothing left to sign out.
        const held = hasSlackCredential(connectorStateDir(), stored.account_key);
        // A credential secure storage cannot open (or already would not) cannot sign out either: the release goes on,
        // and the row says Brief could not read its session (Slack was never asked), not that Slack was unreachable.
        let unreadableSession = held && unreadable.has(id);
        const credential =
          held && !unreadableSession
            ? await loadSlackCredential(connectorStateDir(), deps.cipher(), stored.account_key).catch((e: unknown) => {
                if (e instanceof SlackSessionUnreadableError) unreadableSession = true;
                return null;
              })
            : null;
        let confirmed = !held;
        // Unreadable, a session this process signed in still has its origin: a pasted one is left signed in all the same.
        const pasted = (credential ? credential.origin : unreadableSession ? origins.get(id) : undefined) === 'pasted';
        if (pasted) leftSignedIn.add(id);
        else leftSignedIn.delete(id);
        origins.delete(id);
        originRead.delete(id);
        unreadable.delete(id);
        if (credential && row && !pasted) {
          try {
            const proxy = await deps.resolveProxy();
            const env = fixtureEnv();
            const client = new SlacrawlClient({
              ...fixtureHelperOptions('slacrawl'),
              binaryPath: binaryPath(),
              storeDir: storeDir(row.store_id),
              session: { token: credential.token, cookie: credential.cookie },
              ...(proxy ? { proxy } : {}),
              ...(deps.spawnFn ? { spawnFn: deps.spawnFn } : {}),
              ...(env ? { fixtureEnv: env } : {}),
            });
            await client.authSignout({ signal: AbortSignal.timeout(SIGNOUT_TIMEOUT_MS) });
            confirmed = true;
          } catch {
            confirmed = false;
          }
        }
        const unconfirmed = !confirmed && !pasted;
        if (unconfirmed && unreadableSession) signoutUnreadable.add(id);
        else signoutUnreadable.delete(id);
        if (unconfirmed && !unreadableSession) signoutUnconfirmed.add(id);
        else signoutUnconfirmed.delete(id);
        await deleteSlackCredential(connectorStateDir(), stored.account_key);
        if (row) await rm(storeDir(row.store_id), { recursive: true, force: true });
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
