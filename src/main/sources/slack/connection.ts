import type { ConnectorState } from '../../../shared/web/types.js';
import type { SlackSignInError, SlackSignInEvent } from '../../../shared/web/slack.js';
import { getSourceConnection } from '../../../db/source/sourceAccounts.js';
import { retentionOperations } from '../../../db/source/sourceRetentionOperations.js';
import {
  activateSlack,
  parseSlackAccountKey,
  slackAccount,
  slackAccountByKey,
  slackAccounts,
  type SlackSourceAccount,
} from '../../../db/slack/slackAccounts.js';
import { slackSelectionConfirmed } from '../../../db/slack/slackConversations.js';
import { readSlackConfig, setSlackAccountWindow, slackWindowDays } from '../../../connectors/slack/config.js';
import { SourceContractError } from '../../../source/contract.js';
import { connectorStateDir } from '../../env.js';
import { describeSyncError } from '../../sourceSyncErrors.js';
import type { ConnectOptions } from '../module.js';
import type { SlackRuntime } from './runtime.js';
import { SIGN_IN_SLOT, SLACK_ID } from './runtime.js';

function emit(r: SlackRuntime, event: SlackSignInEvent): void {
  r.deps.sendSignIn(event);
}

/**
 * Whether a finished sign-in may still save and enable `key`: 'current' when
 * it was not cancelled, the caller's epoch holds, the workspace's generation
 * is the one the sign-in began with (a Disconnect moves it) and no
 * Disconnect of it is pending; 'pending' when one is; 'cancelled' when the
 * user cancelled or a Disconnect happened meanwhile.
 */
function signInFence(
  r: SlackRuntime,
  key: string,
  startedAt: ReadonlyMap<string, number>,
  isCurrent: (() => boolean) | undefined,
  signal: AbortSignal,
): 'current' | 'pending' | 'cancelled' {
  const { db } = r;
  // Cancel aborts the run without moving the epoch: checked here, in the same turn as the commit.
  if (signal.aborted) return 'cancelled';
  const d = db();
  const stored = slackAccountByKey(d, key);
  if (
    stored &&
    retentionOperations(d).some((op) => op.source === 'slack' && (op.allAccounts || op.accountIds.includes(stored.id)))
  )
    return 'pending';
  if (isCurrent && !isCurrent()) return 'cancelled';
  const began = stored ? startedAt.get(stored.id) : undefined;
  return stored && began !== undefined && began !== getSourceConnection(d, stored.id).generation
    ? 'cancelled'
    : 'current';
}
function signInError(e: unknown): SlackSignInError {
  // A deletion still running, or any unfinished Disconnect of this workspace.
  if (
    e instanceof SourceContractError &&
    (e.code === 'slack-cleanup-pending' || e.code.startsWith('disconnect-pending'))
  )
    return 'cleanup-pending';
  return 'verify-failed';
}

/**
 * Add Slack workspace, Reconnect and Sign in again (add-browser-session-sources tasks 8.7, 17.6). Only the user's
 * choice starts it: Slack's site data in the Brief-owned browser connects nothing by itself. The user signs in in the
 * visible window (D3), and the signed-in page's team and user identify the workspace (slack-workspace "A Slack account
 * is the signed-in user in one workspace"). Brief reads the catalog only, and the picker opens before any history is
 * read. No token, no credential file and no helper is used.
 */
async function connectSlack(
  r: SlackRuntime,
  startImport: (account: SlackSourceAccount) => void,
  options?: ConnectOptions,
): Promise<ConnectorState> {
  const { ctx, runs, connectorStatus, setStatus, catalogStarted, suggestStarted, now, db, account, spec, settle } = r;
  const port = r.deps.browser;
  const d = db();
  if (runs.running(SIGN_IN_SLOT)) {
    emit(r, { state: 'failed', error: 'already-signing-in' });
    return connectorStatus.get(SLACK_ID) ?? settle();
  }
  const abort = new AbortController();
  runs.hold(SIGN_IN_SLOT, abort);
  // Each workspace's generation as the sign-in began: a Disconnect while it runs moves it on.
  const startedAt = new Map(slackAccounts(d).map((a) => [a.id, getSourceConnection(d, a.id).generation]));
  const work = (async (): Promise<ConnectorState> => {
    emit(r, { state: 'opened' });
    // A session that the user chose after `several-signed-in` binds with no window, as a new workspace (D3).
    const chosenKey = options?.chooseSignedIn && options.accountKey ? options.accountKey : null;
    const expectedKey = chosenKey ? null : (options?.accountKey ?? null);
    const result = await port.signIn(
      chosenKey
        ? {
            provider: 'slack',
            mode: 'choose',
            expected: { provider: 'slack', accountKey: chosenKey },
            signal: abort.signal,
          }
        : expectedKey
          ? {
              provider: 'slack',
              mode: 'reconnect',
              expected: { provider: 'slack', accountKey: expectedKey },
              signal: abort.signal,
            }
          : { provider: 'slack', mode: 'connect', signal: abort.signal },
    );
    // A result that connects no workspace ends the sign-in with no failed event: the connect block states its outcome
    // from the sign-in progress (clarify-source-connection-settings D2). A wrong account at Sign in again is not used,
    // and the workspace and its records stay as they were. Several signed-in workspaces with none connected (D3):
    // Brief does not choose one. A workspace that is connected already and was not asked for again is refused.
    if (
      abort.signal.aborted ||
      (result.kind !== 'signed-in' && result.kind !== 'already-connected') ||
      (result.kind === 'already-connected' && expectedKey !== result.identity.accountKey)
    ) {
      emit(r, { state: 'cancelled' });
      return settle();
    }
    emit(r, { state: 'verifying' });
    const key = result.identity.accountKey;
    const ids = parseSlackAccountKey(key);
    if (!ids) {
      emit(r, { state: 'failed', error: 'verify-failed' });
      return settle();
    }
    const fence = signInFence(r, key, startedAt, options?.isCurrent, abort.signal);
    if (fence !== 'current') {
      emit(r, fence === 'pending' ? { state: 'failed', error: 'cleanup-pending' } : { state: 'cancelled' });
      return settle();
    }
    let a: ReturnType<typeof activateSlack>;
    try {
      const config = readSlackConfig(connectorStateDir());
      const days = options?.backfillDays ?? (expectedKey ? slackWindowDays(config, key) : config.backfillDays);
      const held = slackAccountByKey(d, key);
      const row = held ? slackAccount(d, held.id) : undefined;
      a = activateSlack(d, {
        teamId: ids.teamId,
        userId: ids.userId,
        teamName: result.identity.label,
        teamUrl: row?.team_url ?? '',
        enterpriseId: row?.enterprise_id ?? null,
        windowDays: days,
        now: now(),
      });
      setSlackAccountWindow(connectorStateDir(), key, days);
    } catch (e) {
      emit(r, { state: 'failed', error: signInError(e) });
      return settle();
    }
    setStatus(SLACK_ID, 'connected');
    // The sign-in's catalog read searches suggestions too: both count toward the picker's pacing.
    catalogStarted.set(a.id, now());
    suggestStarted.set(a.id, now());
    try {
      // The catalog only: the picker opens before any history is read.
      const s = await spec(account(a.id), 'catalog');
      if (s) await ctx.backfill(s, abort.signal, 'boot');
    } catch (e) {
      // The picker still opens with what the catalog holds.
      console.warn('[slack] catalog read failed:', describeSyncError(e));
    }
    emit(r, { state: 'done', workspace: result.identity.label, accountId: a.id });
    // Sign in again: a workspace whose picker was saved before goes on importing.
    if (slackSelectionConfirmed(d, a.id)) startImport(account(a.id));
    return settle();
  })();
  void runs.track(SIGN_IN_SLOT, work);
  try {
    return await work;
  } finally {
    runs.drop(SIGN_IN_SLOT, abort);
  }
}

export function createSlackConnection(r: SlackRuntime, startImport: (account: SlackSourceAccount) => void) {
  return {
    connect: (options?: ConnectOptions) => connectSlack(r, startImport, options),
  };
}
