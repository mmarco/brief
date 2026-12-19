import { enabledSlackAccounts, slackAccount, type SlackSourceAccount } from '../../../db/slack/slackAccounts.js';
import { slackSelectionConfirmed } from '../../../db/slack/slackConversations.js';
import { getSourceConnection } from '../../../db/source/sourceAccounts.js';
import { SlackError } from '../../../connectors/slack/errors.js';
import { SLACK_CONVERSATIONS_PER_CHECK, type SlackSourceSpec } from '../../slackSourceDriver.js';
import { SCHEDULED_COMMITTED_PAGES } from '../../sourceWorkBudget.js';
import { describeSyncError, safeSyncError } from '../../sourceSyncErrors.js';
import { runScheduledCheck } from '../context.js';
import type { SourceModule } from '../module.js';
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
  /** The first check after the picker starts held downloads beside the check. */
  function startImport(a: SlackSourceAccount): void {
    startFiles(a);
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
  /** Boot: every enabled workspace with a saved picker checks, then downloads; one without a connected page reads nothing. */
  const resume: NonNullable<SourceModule['resume']> = async () => {
    const d = db();
    for (const stored of enabledSlackAccounts(d)) {
      const row = slackAccount(d, stored.id);
      if (!row || row.session_lost_at || !slackSelectionConfirmed(d, stored.id)) continue;
      startImport(account(stored.id));
    }
    if (enabledSlackAccounts(d).length) settle();
  };
  const runScheduled: NonNullable<SourceModule['runScheduled']> = (accountId, generation, executionKey, scope) => {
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
      // After a send (messaging-polish D6): the recent history of the asked conversations only.
      const s: SlackSourceSpec | null = await spec(
        a,
        'check',
        scope?.conversations.length ? { conversations: scope.conversations } : {},
      );
      if (!s) return { state: 'blocked', reason: 'reconnect-required', errorCode: 'slack-session-missing' };
      const connection = getSourceConnection(d, accountId);
      if (connection.enabled && connection.generation === generation) startFiles(a);
      try {
        const result = await ctx.backfill(s, signal, 'automatic', SCHEDULED_COMMITTED_PAGES);
        startFiles(a);
        startEmoji(a);
        const outcome = result.accountOutcomes?.find(
          (entry) => entry.accountId === accountId && entry.generation === generation,
        );
        if (outcome?.state === 'failed' && outcome.errorCode === 'slack-rate-paused') {
          ctx.statusChanged?.();
          const until = paused();
          return until ? { state: 'deferred', notBefore: until } : { state: 'completed' };
        }
        if (outcome?.state === 'failed')
          throw Object.assign(new SlackError('slack-offline'), { accountOutcomes: result.accountOutcomes });
        return {
          state: result.yielded ? 'yielded' : 'completed',
          ...(result.accountOutcomes ? { accountOutcomes: result.accountOutcomes } : {}),
        };
      } catch (e) {
        if (safeSyncError(e).code === 'slack-invalid-auth') {
          const reported =
            e !== null && typeof e === 'object' && 'accountOutcomes' in e
              ? (e as { accountOutcomes?: unknown }).accountOutcomes
              : undefined;
          ctx.statusChanged?.();
          return {
            state: 'blocked',
            reason: 'reconnect-required',
            errorCode: 'slack-invalid-auth',
            ...(Array.isArray(reported) ? { accountOutcomes: reported } : {}),
          };
        }
        if (!signal.aborted) console.warn('[slack] check failed:', describeSyncError(e));
        throw e;
      }
    });
  };
  return { runCheck, startImport, resume, runScheduled };
}
