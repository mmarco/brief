import { enabledSlackAccounts, slackAccount, type SlackSourceAccount } from '../../../db/slack/slackAccounts.js';
import { slackSelectionConfirmed } from '../../../db/slack/slackConversations.js';
import { SlacrawlError } from '../../../connectors/slack/slacrawl-client.js';
import { connectorStateDir } from '../../env.js';
import { SLACK_CONVERSATIONS_PER_CHECK, type SlackSourceSpec } from '../../slackSourceDriver.js';
import { SCHEDULED_COMMITTED_PAGES } from '../../sourceWorkBudget.js';
import { describeSyncError, safeSyncError } from '../../sourceSyncErrors.js';
import { runScheduledCheck } from '../context.js';
import type { SourceModule } from '../module.js';
import { hasSlackCredential, SlackSessionUnreadableError } from './credential.js';
import type { SlackRuntime } from './runtime.js';
import { slot } from './runtime.js';
export function createSlackChecks(
  r: SlackRuntime,
  startFiles: (account: SlackSourceAccount) => void,
  startEmoji: (account: SlackSourceAccount) => void = () => undefined,
) {
  const { ctx, runs, now, db, account, spec, settle } = r;
  function runCheck(a: SlackSourceAccount, maxConversations: number): Promise<void> {
    const key = slot(a.id);
    const joined = runs.running<void>(key);
    if (joined) return joined;
    const abort = new AbortController();
    runs.hold(key, abort);
    const run = (async (): Promise<void> => {
      try {
        const s = await spec(a, 'check', { maxConversations });
        if (!s) return;
        await ctx.backfill(s, abort.signal, 'boot');
      } catch (e) {
        // Code and origin only: the schedule records the failure, main.log says where it came from.
        if (!abort.signal.aborted) console.warn('[slack] check failed:', describeSyncError(e));
        throw e;
      } finally {
        runs.drop(key, abort);
        ctx.statusChanged?.();
      }
    })();
    return runs.track(key, run);
  }
  /** The first check after the picker, then downloads; never blocks the caller. */
  function startImport(a: SlackSourceAccount): void {
    void runCheck(a, SLACK_CONVERSATIONS_PER_CHECK)
      .then(() => {
        startFiles(account(a.id));
        startEmoji(account(a.id));
      })
      .catch((e: unknown) => {
        console.warn('[slack] import paused:', describeSyncError(e));
        ctx.statusChanged?.();
      });
  }
  /** Boot: every enabled workspace with a session and a saved picker checks, then downloads. */
  const resume: NonNullable<SourceModule['resume']> = async () => {
    const d = db();
    for (const stored of enabledSlackAccounts(d)) {
      const row = slackAccount(d, stored.id);
      if (
        !row ||
        row.session_lost_at ||
        !slackSelectionConfirmed(d, stored.id) ||
        !hasSlackCredential(connectorStateDir(), stored.account_key)
      )
        continue;
      startImport(account(stored.id));
    }
    if (enabledSlackAccounts(d).length) settle();
  };
  const runScheduled: NonNullable<SourceModule['runScheduled']> = (accountId, generation, executionKey) => {
    return runScheduledCheck(ctx, executionKey, async (signal) => {
      const d = db();
      const row = slackAccount(d, accountId);
      if (!row || row.session_lost_at)
        return { state: 'blocked', reason: 'reconnect-required', errorCode: 'slack-invalid-auth' };
      // Nothing is read until the user saves the picker (spec: the picker opens before any history is read).
      if (!slackSelectionConfirmed(d, accountId)) return { state: 'completed' };
      // Paused by Slack (D119): not a failure; the next check is planned when the pause ends.
      const paused = (): number | null => {
        const until = slackAccount(d, accountId)?.paused_until ?? null;
        return until && until > now() ? until : null;
      };
      const pausedBefore = paused();
      if (pausedBefore) return { state: 'deferred', notBefore: pausedBefore };
      const a: SlackSourceAccount = { ...account(accountId), generation };
      let s: SlackSourceSpec | null;
      try {
        s = await spec(a, 'check', {});
      } catch (e) {
        // The session is there but secure storage will not open it (a re-signed bundle never will): for the user a
        // lost session, blocked until Sign in again writes a fresh credential, never a check that silently read
        // nothing and never a retry that asks secure storage again.
        if (!(e instanceof SlackSessionUnreadableError)) throw e;
        ctx.statusChanged?.();
        return { state: 'blocked', reason: 'reconnect-required', errorCode: e.code };
      }
      if (!s) return { state: 'blocked', reason: 'reconnect-required', errorCode: 'slack-session-missing' };
      try {
        const result = await ctx.backfill(s, signal, 'automatic', SCHEDULED_COMMITTED_PAGES);
        startFiles(a);
        startEmoji(a);
        const outcome = result.accountOutcomes?.[0];
        if (outcome?.state === 'failed' && outcome.errorCode === 'slack-rate-paused') {
          ctx.statusChanged?.();
          const until = paused();
          return until ? { state: 'deferred', notBefore: until } : { state: 'completed' };
        }
        if (outcome?.state === 'failed') throw new SlacrawlError('slack-offline');
        return { state: result.yielded ? 'yielded' : 'completed' };
      } catch (e) {
        if (safeSyncError(e).code === 'slack-invalid-auth') {
          ctx.statusChanged?.();
          return { state: 'blocked', reason: 'reconnect-required', errorCode: 'slack-invalid-auth' };
        }
        if (!signal.aborted) console.warn('[slack] check failed:', describeSyncError(e));
        throw e;
      }
    });
  };
  return { runCheck, startImport, resume, runScheduled };
}
