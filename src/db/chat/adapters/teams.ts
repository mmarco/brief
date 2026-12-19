/**
 * Microsoft Teams as a chat source of the shared Chat reads (unify-teams-shared-surfaces D5). History, discussions,
 * recipients and catalog facts come from the Teams tables keyed by the Teams source account. A channel reply names
 * its root post in `parent`; the root has no parent.
 */
import { visibleTeamsContactId } from '../../teams/teamsContacts';
import { teamsSummaries } from '../../teams/teamsInspection';
import { teamsDetailFacts, teamsOwnMembers } from '../../teams/teamsDetailFacts';
import { cleanText } from '../../source/inspectionHelpers';
import { teamsInboxFacts } from './teamsInbox';
import type { Db } from '../../index';
import type { ChatDetailAdapter } from './detailTypes';
import type { ChatSourceAdapter, ThreadRootRow } from './types';
import type { TeamsDetail } from '../../../shared/web/sourceInspection';

/** The shared kind of a Teams conversation row `c`: a meeting chat is a group; a channel with privacy evidence is private. */
const sharedKind = (c: string): string =>
  `CASE WHEN ${c}.kind='meeting' THEN 'group' WHEN ${c}.kind='channel' AND EXISTS(SELECT 1 FROM teams_private_channels p
    WHERE p.account_id=${c}.account_id AND p.conversation=${c}.conversation) THEN 'private' ELSE ${c}.kind END`;
/** The catalog the shared reads list: reachable conversations only. A conversation the account lost is not listed. */
const CATALOG = `(SELECT c.account_id,c.conversation,c.name,c.kind teams_kind,${sharedKind('c')} shared_kind
  FROM teams_conversations c WHERE c.accessible=1)`;
const live = (alias: string): string =>
  `JOIN source_records ${alias}_live ON ${alias}_live.id=${alias}.record_id AND ${alias}_live.state='live'`;
/** A held live reply of the root `m`. */
const heldReply = `EXISTS (SELECT 1 FROM teams_messages reply INDEXED BY teams_thread ${live('reply')}
  WHERE reply.account_id=m.account_id AND reply.conversation=m.conversation AND reply.parent=m.message)`;

/**
 * Teams Threads membership, as the earlier Teams thread list chose it: (automatically relevant ∪ followed in Brief) −
 * unfollowed in Brief, over reachable channels. Automatic relevance: a message that mentions the user, the user's own
 * reply, or the user's own post that has a held reply. A Brief follow admits a discussion while its root or a reply is
 * held and live. `target` narrows every arm to `@conversation`/`@parent`.
 */
export function teamsRelevantRoots(target = false): string {
  const channel = `JOIN teams_conversations c ON c.account_id=m.account_id AND c.conversation=m.conversation
    AND c.kind='channel' AND c.accessible=1`;
  const narrow = target ? ' AND m.conversation=@conversation AND coalesce(m.parent,m.message)=@parent' : '';
  // Each arm reads its own partial index (migration 128), as Slack's arms do: the account's mentions, then its own
  // messages. No arm walks every Teams message of the account.
  const select = `SELECT m.conversation native,coalesce(m.parent,m.message) parentId FROM teams_messages m`;
  const auto = `${select} INDEXED BY teams_messages_mentions ${live('m')} ${channel}
    WHERE m.account_id=@account AND m.mentions_self=1${narrow}
    UNION ${select} INDEXED BY teams_messages_outgoing ${live('m')} ${channel}
    WHERE m.account_id=@account AND m.direction='outgoing' AND m.parent IS NOT NULL${narrow}
    UNION ${select} INDEXED BY teams_messages_outgoing ${live('m')} ${channel}
    WHERE m.account_id=@account AND m.direction='outgoing' AND m.parent IS NULL AND ${heldReply}${narrow}`;
  // The followed discussion is held when its root (by its unique key) or a reply (by teams_thread) is held and live.
  const follows = `SELECT o.conversation_id native,o.parent_id parentId FROM chat_follow_overrides o
    JOIN teams_conversations c ON c.account_id=o.account_id AND c.conversation=o.conversation_id AND c.kind='channel' AND c.accessible=1
    WHERE o.account_id=@account AND o.source='teams' AND o.followed=1${target ? ' AND o.conversation_id=@conversation AND o.parent_id=@parent' : ''}
      AND (EXISTS (SELECT 1 FROM teams_messages m ${live('m')} WHERE m.account_id=@account AND m.conversation=o.conversation_id
          AND m.message=o.parent_id)
        OR EXISTS (SELECT 1 FROM teams_messages m INDEXED BY teams_thread ${live('m')} WHERE m.account_id=@account
          AND m.conversation=o.conversation_id AND m.parent=o.parent_id))`;
  return `SELECT x.native,x.parentId FROM (${auto} UNION ${follows}) x WHERE NOT EXISTS (SELECT 1 FROM chat_follow_overrides u
    WHERE u.account_id=@account AND u.conversation_id=x.native AND u.parent_id=x.parentId AND u.source='teams' AND u.followed=0)`;
}

/** A listed root's held members (`j.value` = `[native, parentId, ...]`): the root post and its replies. */
const memberArm = (value: string): string =>
  `(SELECT ${value} FROM teams_messages m ${live('m')} WHERE m.account_id=@account AND m.conversation=j.value->>0
    AND ((m.message=j.value->>1 AND m.parent IS NULL) OR m.parent=j.value->>1))`;
const replyArm = (value: string): string =>
  `(SELECT ${value} FROM teams_messages m ${live('m')} WHERE m.account_id=@account AND m.conversation=j.value->>0 AND m.parent=j.value->>1)`;

const teamsDetails = {
  bodyFormatSql: "'text'",
  // Teams files open through the Teams action owner, never as a stored copy: the shared file rows list none.
  attachmentsSql: 'SELECT record_id FROM teams_messages WHERE 0 AND record_id IN ($IDS)',
  partiesSql: null,
  reactionsSql: null,
  factsExtraSql: 'payload,conversation teamsConversation,revision teamsRevision,direction,mentions_self mentionsSelf',
  chatSql: null,
  quotesSql: null,
  prepareSlackReactions: () => ({ reactions: new Map(), names: undefined }),
  // A Teams reaction is a Teams action (TeamsMessageActions), not a shared reaction request.
  buildDetail: ({ db, account, conversation, message, m, base }) => {
    const facts = teamsDetailFacts(
      db,
      {
        accountId: account.id,
        conversation: m.teamsConversation ?? conversation.nativeConversationId,
        payload: m.payload ?? null,
        direction: message.direction,
        timestamp: message.timestamp,
      },
      () => teamsOwnMembers(db, account.id),
    );
    const detail = {
      ...base,
      source: 'teams',
      conversation: {
        name: conversation.label,
        kind: conversation.meeting
          ? 'meeting'
          : conversation.kind === 'private'
            ? 'channel'
            : conversation.kind === 'channel' || conversation.kind === 'direct'
              ? conversation.kind
              : 'group',
      },
      parent: message.parentId,
      mentionsSelf: !!m.mentionsSelf,
      deepLinkUri: null,
      editedAt: null,
      teamsRevision: m.teamsRevision ?? 0,
      ...facts,
    } satisfies TeamsDetail;
    return detail;
  },
} satisfies ChatDetailAdapter;

export const teamsChatAdapter: ChatSourceAdapter = {
  source: 'teams',
  details: teamsDetails,
  table: 'teams_messages',
  conversation: 'conversation',
  native: 'message',
  order: 'timestamp',
  parent: 'parent',
  // A deletion is the record's state: the shared reads join live records only.
  deleted: '0',
  ...teamsInboxFacts,
  directionSql: 'm.direction',
  parentColumn: 'm.parent',
  // A channel post counts its held live replies; a reply and a chat message have none.
  replyCount: `CASE WHEN m.parent IS NULL THEN nullif((SELECT count(*) FROM teams_messages reply INDEXED BY teams_thread ${live('reply')}
    WHERE reply.account_id=m.account_id AND reply.conversation=m.conversation AND reply.parent=m.message),0) END`,
  liveSystemWhere: '',
  catalogTable: CATALOG,
  catalogNative: 'conversation',
  catalogLabel: 'name',
  catalogKind: 'shared_kind',
  recentKind: 'c.shared_kind',
  recentOrder: 'm.timestamp*1000',
  catalogSignatureSql: `SELECT c.conversation,c.kind,c.team_id,c.name,c.accessible,EXISTS(SELECT 1 FROM teams_private_channels p
      WHERE p.account_id=c.account_id AND p.conversation=c.conversation) private FROM teams_conversations c WHERE c.account_id=? ORDER BY c.conversation`,
  // A recipient is a held member with a verified work address. Teams names no other address for a member.
  recipientIdentitiesSql: `SELECT 0 priority,v.member nativeId,'email' kind,coalesce(nullif(mem.name,''),v.email) label,v.email value
    FROM teams_verified_emails v JOIN teams_members mem USING(account_id,conversation,member) WHERE v.account_id=@accountId
    AND v.member NOT IN (SELECT json_extract(o.payload,'$.message.author') FROM teams_messages o
      WHERE o.account_id=@accountId AND o.direction='outgoing' AND o.payload IS NOT NULL)`,
  recipientMembersSql: `SELECT mem.conversation id,mem.member FROM teams_members mem JOIN teams_conversations c USING(account_id,conversation)
    WHERE mem.account_id=? AND c.kind IN ('direct','group') AND c.accessible=1`,
  recipientMembersArgs: (accountId: string) => [accountId],
  recipientOwnSql:
    "SELECT DISTINCT json_extract(payload,'$.message.author') FROM teams_messages WHERE account_id=? AND direction='outgoing' AND payload IS NOT NULL",
  recipientOwnArgs: (accountId: string) => [accountId],
  recipientNativeColumn: 'member',
  recipientChatColumn: 'conversation',
  recipientStoreOwn: () => false,
  recipientProof: (db, recipient) =>
    db
      .prepare(
        "SELECT 'member' kind,conversation id,0 ordinal,0 revision FROM teams_verified_emails WHERE account_id=? AND member=? ORDER BY conversation LIMIT 1",
      )
      .get(recipient.accountId, recipient.nativeId) as ReturnType<ChatSourceAdapter['recipientProof']>,
  recipientProofValid: (db, recipient, witness) =>
    witness.kind === 'member' &&
    !teamsOwnMembers(db, recipient.accountId).has(recipient.nativeId) &&
    !!db
      .prepare('SELECT 1 FROM teams_verified_emails WHERE account_id=? AND conversation=? AND member=?')
      .get(recipient.accountId, witness.id, recipient.nativeId),
  threadCountSql: `SELECT count(*) FROM (${teamsRelevantRoots()})`,
  threadRoots: (db, accountId) => teamsRoots(db, accountId),
  threadPageDetailSql: `json_array(${replyArm('count(*)')},${memberArm(`coalesce(sum(${teamsInboxFacts.unreadSql}),0)`)})`,
  threadPageSubscribedSql: 'NULL',
  threadPageSystemSql: '',
  threadPageReasonsSql: `json_array(${memberArm('coalesce(max(m.mentions_self),0)')},0,
    ${replyArm("coalesce(max(m.direction='outgoing'),0)")},
    ${memberArm("coalesce(max(m.parent IS NULL AND m.direction='outgoing'),0)")}*(${replyArm('count(*)')}>0))`,
  threadFollowTarget: false,
  threadMentionCoverage: () => null,
  threadShown: (db, ref) =>
    !!db
      .prepare(`SELECT 1 FROM (${teamsRelevantRoots(true)}) LIMIT 1`)
      .get({ account: ref.accountId, conversation: ref.nativeConversationId, parent: ref.parentId }),
  threadMembers: (db, ref) => {
    const args = { account: ref.accountId, conversation: ref.nativeConversationId, parent: ref.parentId };
    if (!db.prepare(`SELECT 1 FROM (${teamsRelevantRoots(true)}) LIMIT 1`).get(args))
      throw new Error('chat-thread-ineligible');
    const rows = db
      .prepare(
        `SELECT m.record_id id,m.message native,CAST(m.timestamp AS TEXT) 'order',r.revision FROM teams_messages m
        JOIN source_records r ON r.id=m.record_id AND r.state='live'
        WHERE m.account_id=@account AND m.conversation=@conversation AND ((m.message=@parent AND m.parent IS NULL) OR m.parent=@parent)`,
      )
      .all(args) as Array<{ id: string; native: string; order: string; revision: number }>;
    return { rows, root: args.parent, incomplete: !rows.some((r) => r.native === args.parent) };
  },
  threadCompareOrder: (a, b) => Number(a.order) - Number(b.order),
  descriptorSql: `SELECT c.name label,${sharedKind('c')} kind,0 archived,1 selected,
      CASE WHEN c.accessible=1 THEN NULL ELSE 0 END unavailable,c.kind='meeting' meeting FROM teams_conversations c
      WHERE c.account_id=? AND c.conversation=?`,
  descriptorUsesParties: false,
  descriptorLabel: (db, ref, row, _parties, heading) => {
    const label = cleanText(row.label || ref.nativeConversationId);
    if (row.meeting || row.unavailable !== null || (row.kind !== 'direct' && row.kind !== 'group')) return label;
    const own = teamsOwnMembers(db, ref.accountId);
    const rows = db
      .prepare(
        `SELECT m.member,m.name,v.email FROM teams_members m
        LEFT JOIN teams_verified_emails v USING(account_id,conversation,member)
        WHERE m.account_id=? AND m.conversation=? ORDER BY m.rowid`,
      )
      .all(ref.accountId, ref.nativeConversationId) as Array<{ member: string; name: string; email: string | null }>;
    // Only decorate the complete source-generated label. Never split a title to infer identities.
    const members = rows.filter((m) => !own.has(m.member));
    if (row.kind === 'direct' && members.length !== 1) return label;
    const shown = members.slice(0, 4);
    if (shown.map((m) => m.name).join(', ') === label)
      heading.participants = shown.map((m) => {
        const id = visibleTeamsContactId(db, m.email);
        return { identity: m.member, text: m.name, contact: id ? { id, name: m.name, verified: true } : null };
      });
    return label;
  },
  // Brief does not acquire Teams mutes (design: no Teams import of provider mutes).
  descriptorMute: () => ({ state: 'unsupported' }),
  // A channel's history lists its posts; replies open in the post's thread. A chat has no replies.
  historyMainClause: () => 'AND m.parent IS NULL',
  historyCursorValid: (order: string) => Number.isSafeInteger(Number(order)),
  historyCursorValue: (order: string) => Number(order),
  discussion: (db, ref, parentId) => {
    const root = db
      .prepare(
        `SELECT 1 FROM teams_messages m JOIN source_records r ON r.id=m.record_id AND r.state='live'
        WHERE m.account_id=? AND m.conversation=? AND m.message=? AND m.parent IS NULL`,
      )
      .get(ref.accountId, ref.nativeConversationId, parentId);
    // Teams reports no reply count, so only a missing or deleted root makes the context incomplete.
    return {
      clause: '(m.message=? OR m.parent=?)',
      args: [parentId, parentId],
      parentImported: !!root,
      incomplete: !root,
    };
  },
  discussionSupported: true,
  discussionRoot: (_db, _ref, parentId) => parentId,
  threadSubscribed: () => undefined,
  followHeld: (db, ref, parentId) =>
    !!db
      .prepare('SELECT 1 FROM teams_messages WHERE account_id=? AND conversation=? AND (message=? OR parent=?) LIMIT 1')
      .get(ref.accountId, ref.nativeConversationId, parentId, parentId),
  coverage: (db) => teamsSummaries(db),
  refusal: () => undefined,
} satisfies ChatSourceAdapter;

/** One Teams account's relevant roots, each with its newest held live member. */
function teamsRoots(db: Db, accountId: string): ThreadRootRow[] {
  return db
    .prepare(
      `WITH roots AS MATERIALIZED (${teamsRelevantRoots()})
  SELECT r.native nativeConversationId,r.parentId,coalesce((SELECT max(m.timestamp) FROM teams_messages m ${live('m')}
    WHERE m.account_id=@account AND m.conversation=r.native AND ((m.message=r.parentId AND m.parent IS NULL) OR m.parent=r.parentId)),0) newest
  FROM roots r`,
    )
    .all({ account: accountId }) as ThreadRootRow[];
}
