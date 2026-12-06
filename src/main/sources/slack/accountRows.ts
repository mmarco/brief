import type { ConnectorState } from '../../../shared/web/types.js';
import type { SourceStatusFacts } from '../../../shared/web/sourceStatusMetadata.js';
import { getSourceConnection } from '../../../db/source/sourceAccounts.js';
import { statusRecordCount } from '../../../db/source/sourceStatusMetadata.js';
import { slackAccount, slackAccounts, slackMessageCount } from '../../../db/slack/slackAccounts.js';
import { slackSelectionConfirmed } from '../../../db/slack/slackConversations.js';
import {
  SLACK_NEEDS_SELECTION,
  SLACK_SESSION_LEFT_SIGNED_IN,
  SLACK_SESSION_LOST,
  SLACK_SESSION_UNREADABLE,
  SLACK_SIGNOUT_UNCONFIRMED,
  SLACK_SIGNOUT_UNREADABLE,
  slackPausedMessage,
} from './status.js';
import type { SlackRuntime } from './runtime.js';
import { slot } from './runtime.js';
export function createSlackAccountRows(r: SlackRuntime) {
  const { ctx, runs, signoutUnconfirmed, signoutUnreadable, leftSignedIn, unreadable, originOf, now } = r;
  function accountRows(facts?: SourceStatusFacts): NonNullable<ConnectorState['accounts']> {
    if (!ctx.db) return [];
    const d = ctx.db;
    const at = now();
    return slackAccounts(d).map((a) => {
      const connection = getSourceConnection(d, a.id);
      const row = slackAccount(d, a.id);
      // Settings passes the retrieval worker's facts (never a count on main in their place); source actions' rows count here.
      const count = facts ? statusRecordCount(facts, a.id) : slackMessageCount(d, a.id);
      const running = runs.running(slot(a.id)) !== null;
      const pausedUntil = row?.paused_until && row.paused_until > at ? row.paused_until : null;
      const needsSelection = !!row && !slackSelectionConfirmed(d, a.id);
      const state: NonNullable<ConnectorState['accounts']>[number]['state'] =
        connection.phase === 'deleting'
          ? 'cleanup-pending'
          : !connection.enabled
            ? 'disconnected-retained'
            : row?.session_lost_at || unreadable.has(a.id)
              ? 'reconnect-needed'
              : pausedUntil
                ? 'interrupted'
                : running || !row?.first_import_done_at
                  ? 'importing'
                  : 'connected';
      // Slack ending the session and secure storage refusing Brief's copy of it both ask to Sign in again; the row says which.
      const message =
        state === 'reconnect-needed'
          ? row?.session_lost_at
            ? SLACK_SESSION_LOST
            : SLACK_SESSION_UNREADABLE
          : state === 'interrupted' && pausedUntil
            ? slackPausedMessage(pausedUntil)
            : needsSelection && connection.enabled
              ? SLACK_NEEDS_SELECTION
              : leftSignedIn.has(a.id) && !connection.enabled
                ? SLACK_SESSION_LEFT_SIGNED_IN
                : signoutUnreadable.has(a.id) && !connection.enabled
                  ? SLACK_SIGNOUT_UNREADABLE
                  : signoutUnconfirmed.has(a.id) && !connection.enabled
                    ? SLACK_SIGNOUT_UNCONFIRMED
                    : undefined;
      // Only a workspace that imports has a session for Disconnect to sign out.
      const origin = connection.enabled && row ? originOf(a.id, a.account_key) : null;
      return {
        id: a.id,
        key: a.account_key,
        label: a.label ?? a.account_key,
        count,
        state,
        ...(message ? { message } : {}),
        slack: {
          pausedUntil,
          needsSelection,
          windowDays: row?.window_days ?? 0,
          reclaim: facts?.[a.id]?.slackReclaim ?? null,
          signsOut: origin === null ? null : origin === 'window',
        },
      };
    });
  }
  return accountRows;
}
