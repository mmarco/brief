/**
 * The checks before Brief sends a Slack reaction (add-emoji-reactions-and-picker D3). They are the checks of a text
 * send (`active()` and `validateTarget()` in slackSendAttempts.ts) for one held message: the account is enabled, idle,
 * signed in and not paused by Slack, and the message's conversation is held, available, not archived and has the
 * user as a member. Main runs them before the queue and for each live message of a reader page; the backfill worker
 * runs them again inside the queue, before it claims the request. Nothing here sends anything.
 */
import type { Db } from '../index';
import { stmt } from '../statements';
import { requireChatAccount } from '../chat/chatLocalState';
import { getSourceConnection } from '../source/sourceAccounts';
import { slackAccount } from './slackAccounts';
import type { ReactionReason } from '../../shared/web/messageReactions';

/** One held Slack message as a reaction names it, with the flags of its conversation. */
export interface SlackReactionTarget {
  recordId: string;
  accountId: string;
  teamId: string;
  selfId: string;
  conversationId: string;
  ts: string;
  live: boolean;
  /** The conversation is in the account's catalog. */
  held: boolean;
  archived: boolean;
  member: boolean;
  unavailable: boolean;
}

/** The message of a Slack record, or null when the record is no Slack message Brief holds. One indexed read. */
export function slackReactionTarget(db: Db, recordId: string): SlackReactionTarget | null {
  const row = stmt(
    db,
    `SELECT m.record_id recordId,m.account_id accountId,a.team_id teamId,a.user_id selfId,m.conversation_id conversationId,
      m.ts,r.state='live' live,c.conversation_id IS NOT NULL held,COALESCE(c.is_archived,0) archived,
      COALESCE(c.is_member,0) member,c.unavailable_at IS NOT NULL unavailable
      FROM slack_messages m JOIN source_records r ON r.id=m.record_id JOIN slack_accounts a ON a.account_id=m.account_id
      LEFT JOIN slack_conversations c ON c.account_id=m.account_id AND c.conversation_id=m.conversation_id
      WHERE m.record_id=?`,
  ).get(recordId) as
    | (Omit<SlackReactionTarget, 'live' | 'held' | 'archived' | 'member' | 'unavailable'> &
        Record<'live' | 'held' | 'archived' | 'member' | 'unavailable', number>)
    | undefined;
  if (!row) return null;
  return {
    ...row,
    live: row.live === 1,
    held: row.held === 1,
    archived: row.archived === 1,
    member: row.member === 1,
    unavailable: row.unavailable === 1,
  };
}

/**
 * Why the account takes no reaction now, or null: removed, disabled, busy (a reimport or a removal), signed out, or
 * paused by Slack (`paused_until`, as for a send: `rate-limited`).
 */
export function slackReactionAccountRefusal(db: Db, accountId: string, now: number): ReactionReason | null {
  try {
    requireChatAccount(db, 'slack', accountId);
    const connection = getSourceConnection(db, accountId),
      account = slackAccount(db, accountId);
    if (!connection.enabled || connection.phase !== 'idle' || !account || account.session_lost_at !== null)
      return 'account-unavailable';
    if (account.paused_until !== null && account.paused_until > now) return 'rate-limited';
    return null;
  } catch {
    return 'account-unavailable';
  }
}

/** Why the message takes no reaction now, or null. */
export function slackReactionTargetRefusal(target: SlackReactionTarget | null): ReactionReason | null {
  if (!target || !target.live || !target.held || target.unavailable) return 'target-unavailable';
  if (target.archived) return 'archived';
  if (!target.member) return 'not-member';
  return null;
}
