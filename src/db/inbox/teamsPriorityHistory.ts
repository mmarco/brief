/** Bounded Teams context for a priority decision. This reader never sends data. */
import type { Db } from '../index';
import { TEAMS_ACCOUNT, teamsAccountOf } from '../teams/teamsAccountSql';
import { teamsConversationAttentionOverride } from '../teams/teamsAttention';
import { priorityContextSettings } from './priorities';
import { attentionParams, attentionSql } from './inboxAttention';
import { visibleInboxAccounts } from './inboxMembership';

export interface TeamsPriorityTurn {
  id: string;
  text: string;
  outgoing: boolean;
}

export function readTeamsPriorityHistory(
  db: Db,
  target: { account: string; conversation: string; message: string },
  includeSentReplies: boolean,
  now = Date.now(),
): TeamsPriorityTurn[] {
  const consent = priorityContextSettings(db);
  if (!consent.teamsHistoryEnabled) return [];
  const sentAllowed = includeSentReplies && consent.teamsIncludeSentReplies === true;
  // A Teams account the account mode shows, not being removed (the shared Inbox account list).
  const accountId = db
    .prepare("SELECT id FROM source_accounts WHERE source='teams' AND account_key=?")
    .pluck()
    .get(target.account) as string | undefined;
  if (!accountId || !visibleInboxAccounts(db).some((account) => account.id === accountId)) return [];
  // The shared attention rule decides which turns may be used (unify-teams-shared-surfaces 5.5): a muted message is never
  // evidence, by its sender, its conversation rule or its message type.
  const muted = attentionSql(db, 'teams').muted;
  const params = attentionParams(db, now);
  if (teamsConversationAttentionOverride(db, target.account, target.conversation) === 'never') return [];
  const row = db
    .prepare(
      `SELECT m.parent,m.timestamp sentAt,c.kind
    FROM teams_messages m JOIN teams_conversations c USING(account_id,conversation)
    WHERE m.account_id=${TEAMS_ACCOUNT} AND m.conversation=? AND m.message=? AND c.accessible=1
      AND m.payload IS NOT NULL AND json_extract(m.payload,'$.message.own')=0
      AND NOT ${muted}`,
    )
    .get(target.account, target.conversation, target.message, params) as
    { parent: string | null; sentAt: number; kind: string } | undefined;
  if (!row || row.sentAt > now || (row.parent === null && row.kind !== 'direct')) return [];
  const lower = row.sentAt - 168 * 60 * 60 * 1000;
  const scope = row.parent === null ? 'm.parent IS NULL' : '(m.message=@root OR m.parent=@root)';
  const candidates = db
    .prepare(
      `SELECT m.message id,m.payload
    FROM teams_messages m JOIN teams_conversations c USING(account_id,conversation)
    WHERE m.account_id=${teamsAccountOf('@account')} AND m.conversation=@conversation AND c.accessible=1
      AND ${scope} AND m.payload IS NOT NULL AND m.timestamp>=@lower AND m.timestamp<@sentAt
      AND json_extract(m.payload,'$.message.own') IN (0,1)
      AND (json_extract(m.payload,'$.message.own')=0 OR @includeSent=1)
      AND NOT ${muted}
    ORDER BY m.timestamp DESC,m.message DESC LIMIT 20`,
    )
    .all({
      account: target.account,
      conversation: target.conversation,
      root: row.parent,
      lower,
      sentAt: row.sentAt,
      includeSent: sentAllowed ? 1 : 0,
      ...params,
    }) as { id: string; payload: string }[];
  return candidates.reverse().flatMap(({ id, payload }) => {
    const message = JSON.parse(payload) as { message?: { body?: unknown; own?: unknown } };
    const text = typeof message.message?.body === 'string' ? message.message.body.trim() : '';
    return text ? [{ id, text, outgoing: message.message?.own === true }] : [];
  });
}
