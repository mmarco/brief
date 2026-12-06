import type { SourceContext } from '../context.js';
import { createSlackSending } from './sending.js';
import { createSlackReacting } from './reacting.js';
import { slackAccount, slackAccounts } from '../../../db/slack/slackAccounts';
import type { HelperEraseTarget } from '../../../db/source/sourceRecordPurge.js';
import { getSourceConnection } from '../../../db/source/sourceAccounts';
import type { SourceModule } from '../module.js';
import { slackFailure } from './status.js';
import {
  createSlackRuntime,
  SIGN_IN_SLOT,
  SLACK_ID,
  slot,
  filesSlot,
  emojiSlot,
  type SlackSourceDeps,
} from './runtime.js';
import { createSlackConnection } from './connection.js';
import { createSlackAccountRows } from './accountRows.js';
import { createSlackPicker } from './picker.js';
import { createSlackChecks } from './checks.js';
import { createSlackFiles } from './files.js';
import { createSlackEmoji } from './emoji.js';
import { createSlackDisconnect } from './disconnect.js';

export { SLACK_ID, slackStoresRoot, type SlackSourceDeps } from './runtime.js';
export { SLACK_SUGGEST_MAX_AGE_MS, SLACK_SUGGEST_MIN_INTERVAL_MS, SLACK_CATALOG_RETRY_MS } from './picker.js';

export function createSlackSource(ctx: SourceContext, deps: SlackSourceDeps) {
  const r = createSlackRuntime(ctx, deps);
  const recoveryCutoff = r.now();
  const recoveryChecks = new Map<string, number>();
  let stopping = false;
  /** Delete from Brief's in-flight helper erases per workspace (erase-helper-cached-records). */
  const erasing = new Map<string, Set<{ controller: AbortController; running: Promise<void> }>>();
  const sending = createSlackSending({
    db: r.db,
    now: r.now,
    changed: (event) => deps.sendChanged?.(event),
    announce: (accountId) => deps.announceSent?.(accountId),
    execute: async (request, accountId, signal, changed) => {
      const spec = await r.spec(r.account(accountId), 'check');
      if (!spec || !deps.sendWork) throw new Error('slack-send-unavailable');
      return deps.sendWork(request, spec, signal, changed);
    },
  });
  // The Slack reaction writer (add-emoji-reactions-and-picker D3): registered for the IPC handler while this source
  // runs; its work runs on the backfill worker under the account's Slack work queue.
  const reacting = createSlackReacting({
    db: r.db,
    now: r.now,
    storeDir: (accountId) => {
      const row = slackAccount(r.db(), accountId);
      return row ? r.storeDir(row.store_id) : null;
    },
    execute: async (work, accountId, signal) => {
      if (!deps.reactWork) throw new Error('slack-react-unavailable');
      const spec = await r.spec(r.account(accountId), 'check');
      return spec ? deps.reactWork(work, spec, signal) : null;
    },
    announce: (recordId) => deps.reactionWriters?.announce(recordId),
    published: (accountId) => deps.announceSent?.(accountId),
  });
  const unregisterReactions =
    deps.reactionWriters && deps.reactWork ? deps.reactionWriters.register(reacting.writer) : () => undefined;
  const files = createSlackFiles(r);
  const emoji = createSlackEmoji(r);
  const checks = createSlackChecks(r, files.startFiles, emoji.startEmoji);
  const picker = createSlackPicker(r, checks.startImport);
  const connection = createSlackConnection(r, checks.startImport);
  const disconnect = createSlackDisconnect(r);
  const accountRows = createSlackAccountRows(r);
  const module: SourceModule = {
    kind: 'slack',
    boot: 'detached',
    connect: connection.connect,
    cancel(accountId) {
      if (accountId === undefined) r.runs.abort(SIGN_IN_SLOT);
      else {
        r.runs.abortPrefix(slot(accountId));
        r.runs.abort(filesSlot(accountId));
        r.runs.abort(emojiSlot(accountId));
      }
      return r.connectorStatus.get(SLACK_ID) ?? r.settle();
    },
    resume: checks.resume,
    runScheduled: async (accountId, generation, executionKey) => {
      const result = await checks.runScheduled(accountId, generation, executionKey);
      // A successful Slack work turn: the account's not-confirmed reactions read Slack again (D3, D5).
      if (result.state === 'completed' || result.state === 'yielded') reacting.afterWork(accountId);
      return result;
    },
    afterReplay: async () => {
      await disconnect.afterReplay();
      void recoverSending().catch(() => {
        if (!stopping) console.warn('[slack] send recovery unavailable');
      });
      // Reaction recovery: never-claimed requests settle at once; the reads it starts are not awaited here.
      await reacting.recover(recoveryCutoff).catch(() => {
        if (!stopping) console.warn('[slack] reaction recovery unavailable');
      });
    },
    stop: async () => {
      stopping = true;
      await quiesceErases(undefined);
      await sending.quiesce();
      unregisterReactions();
      await reacting.stop();
      await disconnect.stop();
    },
    statusExtras: (facts) => ({ accounts: accountRows(facts) }),
    retention: {
      ...disconnect.retention,
      quiesce: async (accountId) => {
        await quiesceErases(accountId);
        await sending.quiesce(accountId);
        await reacting.stop(accountId);
        await disconnect.retention.quiesce?.(accountId);
      },
    },
  };
  return {
    sendAction: sending.action,
    /** The reaction writer's recovery and quiesce (tests wait on it). */
    reactions: { quiesce: reacting.quiesce },
    module,
    signInLink: connection.signInLink,
    picker: picker.picker,
    refreshPicker: picker.refreshPicker,
    setSelection: picker.setSelection,
    setWindow: picker.setWindow,
    freeFiles: files.freeFiles,
    retryDownloads: files.retryDownloads,
    accountRows,
    failure: slackFailure,
    helperErase,
  };
  /**
   * Delete from Brief: erase one purged message from the workspace's own slacrawl store, offline (no session)
   * (erase-helper-cached-records). Throws when it cannot run now; the purge stays pending and runs it again later.
   */
  async function helperErase(target: Extract<HelperEraseTarget, { source: 'slack' }>): Promise<void> {
    const row = slackAccount(r.db(), target.accountId);
    // A disconnecting workspace erases nothing more: its release removes the whole store and settles the purge.
    if (!row || !deps.eraseMessage || stopping || !getSourceConnection(r.db(), target.accountId).enabled)
      throw new Error('slack-erase-unavailable');
    const env = r.fixtureEnv();
    const controller = new AbortController();
    const running = deps
      .eraseMessage(
        {
          target,
          context: {
            accountId: target.accountId,
            storeDir: r.storeDir(row.store_id),
            binaryPath: r.binaryPath(),
            ...(env ? { fixtureEnv: env } : {}),
          },
        },
        controller.signal,
      )
      .then(() => undefined);
    const held = erasing.get(target.accountId) ?? new Set();
    const entry = { controller, running };
    held.add(entry);
    erasing.set(target.accountId, held);
    try {
      await running;
    } finally {
      held.delete(entry);
    }
  }
  /** Disconnect's quiesce: end the workspace's in-flight erases and wait for them, so release never races one. */
  async function quiesceErases(accountId: string | undefined): Promise<void> {
    const entries = [...erasing.entries()].filter(([id]) => accountId === undefined || id === accountId);
    for (const [, held] of entries) for (const e of held) e.controller.abort();
    for (const [, held] of entries) for (const e of held) await e.running.catch(() => {});
  }
  async function recoverSending(): Promise<void> {
    if (!deps.sendAttempts || stopping) return;
    for (const account of slackAccounts(r.db())) {
      if (!getSourceConnection(r.db(), account.id).enabled) continue;
      let cursor: string | undefined;
      do {
        const page = await deps.sendAttempts(account.id, cursor);
        if (stopping) return;
        for (const attempt of page.items) {
          if (stopping) return;
          if (attempt.createdAt >= recoveryCutoff || attempt.published || attempt.state === 'rejected') continue;
          const remaining = recoveryChecks.get(account.id) ?? 4;
          const networkCheck = remaining > 0 && ['uncertain', 'dispatching', 'acknowledged'].includes(attempt.state);
          if (networkCheck) recoveryChecks.set(account.id, remaining - 1);
          await sending.recover(attempt, recoveryCutoff, networkCheck);
        }
        cursor = page.nextCursor ?? undefined;
        await new Promise<void>((resolve) => setImmediate(resolve));
      } while (cursor);
    }
  }
}
