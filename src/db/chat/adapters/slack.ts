import { slackChatLabel, slackDiscussion } from '../chatSlack';
import { SLACK_CHAT } from '../../messageTables';
import { slackSummaries } from '../../slack/slackInspection';
import { SLACK_HELD_DISCUSSION_SQL, SLACK_THREAD_INDEX } from '../../slack/slackThreads';
import { SLACK_DIRECT_MENTION_SQL, slackInboxFacts } from './slackInbox';
import { slackChatMentionCoverage } from '../../slack/slackChatMentions';
import type { Db } from '../../index';
import type { ChatSourceAdapter } from './types';
import type { ChatDetailAdapter, ChatFactsRow } from './detailTypes';
import type { SlackAttachmentItem, SlackDetail } from '../../../shared/web/sourceInspection';
import type { SlackParticipant, SlackReaction } from '../../../source/contract';
import { slackExternalLink } from '../../../source/contract';
import { cleanText, cleanTextOrNull, normalizeInspectionFile } from '../../source/inspectionHelpers';
import { directCounterpart } from '../../contacts/recordContacts';
import { slackReactionItems, slackReactionNames } from '../../slack/slackInspection';
import { pickSlackEmoji, resolveSlackEmoji, slackRecordEmojiNames } from '../../slack/slackEmoji';
import { withReactionRequests } from '../../reactions/reactionMerge';

const threadLive = (alias: string): string =>
  `JOIN source_records live ON live.id=${alias}.record_id AND live.state='live'`;
const threadArm = (parent: boolean, value: string): string =>
  `(SELECT ${value} FROM slack_messages m${parent ? '' : ` INDEXED BY ${SLACK_THREAD_INDEX}`} ${threadLive('m')}
    WHERE m.account_id=@account AND m.conversation_id=j.value->>0 AND ${parent ? 'm.ts=j.value->>1' : 'm.thread_ts=j.value->>1 AND m.thread_ts IS NOT NULL AND m.ts<>j.value->>1'} AND m.system=0)`;
/** The held live non-system replies of the root `m` (thread index). */
const heldReplySql = (
  where = '',
): string => `EXISTS (SELECT 1 FROM slack_messages reply INDEXED BY ${SLACK_THREAD_INDEX}
      JOIN source_records live_reply ON live_reply.id=reply.record_id AND live_reply.state='live'
      WHERE reply.account_id=m.account_id AND reply.conversation_id=m.conversation_id AND reply.thread_ts=m.ts
        AND reply.thread_ts IS NOT NULL AND reply.ts<>m.ts AND reply.system=0${where})`;

/** A held member's acquired broadcast bits (1 @channel, 2 @here, 4 @everyone) in a channel, else 0. */
const broadcastMaskSql = `coalesce((SELECT f.broadcast_mask FROM slack_chat_mentions f WHERE f.record_id=m.record_id
    AND f.revision=live.revision AND f.input_hash=live.input_hash AND f.policy=1 AND m.conversation_kind IN ('channel','private')),0)`;
const slackDetails = {
  attachmentsSql: `SELECT a.record_id,a.id,coalesce(a.name,a.title,'') name,coalesce(a.mime_type,'') mimeType,a.mode,a.declared_size size,d.byte_count bytes,d.state,d.error_code error,a.external_url link
      FROM slack_attachments a JOIN slack_attachment_downloads d ON d.attachment_id=a.id WHERE a.record_id IN ($IDS) ORDER BY a.record_id,a.ordinal`,
  partiesSql: null,
  reactionsSql: null,
  factsExtraSql:
    'edited_at editedAt,participants_json participants,reactions_json reactions,system,mentions_self mentionsSelf,deep_link deepLink,conversation_kind kind,conversation_name chatName',
  chatSql: null,
  quotesSql: null,
  prepareSlackReactions: (db: Db, accountId: string, facts: Map<string, ChatFactsRow[]>) => {
    const reactions = new Map<string, SlackReaction[]>();
    for (const [id, rows] of facts) reactions.set(id, JSON.parse(rows[0]!.reactions) as SlackReaction[]);
    return { reactions, names: slackReactionNames(db, accountId, [...reactions.values()].flat()) };
  },
  preparePageEmoji: (db: Db, accountId: string, messages, reactions) => {
    const names = messages.flatMap((m) => slackRecordEmojiNames(m.bodyMd ?? '', reactions.get(m.id) ?? []));
    return names.length ? resolveSlackEmoji(db, accountId, names) : {};
  },
  buildDetail: ({
    db,
    account,
    conversation,
    message,
    m,
    people,
    sourceFiles,
    slackReactions,
    reactionNames,
    pageEmoji,
    reactionRequests,
    base,
  }) => {
    const reactions = slackReactions.get(message.id) ?? [];
    const emoji = pickSlackEmoji(pageEmoji, slackRecordEmojiNames(message.bodyMd ?? '', reactions));
    const detail = {
      ...base,
      source: 'slack',
      conversation: {
        name: cleanText(m.chatName),
        kind: m.kind,
        contact: conversation.kind === 'direct' ? directCounterpart(people?.parties ?? []) : null,
      },
      participants: (JSON.parse(m.participants) as SlackParticipant[]).map((p) => ({
        role: p.role,
        self: p.self,
        name: p.self ? null : cleanTextOrNull(p.party.name),
        address: cleanText(p.party.value),
        bot: p.party.bot,
        contact: p.self ? null : (people?.contactOf(p.party.value) ?? null),
      })),
      editedAt: m.editedAt,
      system: !!m.system,
      mentionsSelf: !!m.mentionsSelf,
      reactions: slackReactionItems(db, account.id, reactions, reactionNames),
      attachments: (sourceFiles as SlackAttachmentItem[]).map((a) => ({
        ...normalizeInspectionFile(a),
        link: slackExternalLink(a.link),
      })),
      thread: null,
      deepLinkUri: m.deepLink,
      ...(emoji ? { emoji } : {}),
    } satisfies SlackDetail;
    return withReactionRequests(detail, reactionRequests.get(message.id));
  },
} satisfies ChatDetailAdapter;

export const slackChatAdapter: ChatSourceAdapter = {
  source: 'slack',
  details: slackDetails,
  ...SLACK_CHAT,
  ...slackInboxFacts,
  directionSql: 'm.direction',
  parentColumn: 'm.thread_ts',
  replyCount: 'm.reply_count',
  liveSystemWhere: ' AND m.system=0',
  catalogTable: 'slack_conversations',
  catalogNative: 'conversation_id',
  catalogLabel: 'name',
  catalogKind: "CASE kind WHEN 'im' THEN 'direct' WHEN 'mpim' THEN 'group' ELSE kind END",
  recentKind: "CASE c.kind WHEN 'im' THEN 'direct' WHEN 'mpim' THEN 'group' ELSE c.kind END",
  recentOrder:
    "CAST(substr(m.ts,1,instr(m.ts,'.')-1) AS INTEGER)*1000000+CAST(substr(m.ts,instr(m.ts,'.')+1) AS INTEGER)",
  catalogSignatureSql:
    'SELECT conversation_id,kind,name,dm_user_id,member_ids_json,members_acquired_at IS NOT NULL members_known,is_archived,selected,unavailable_at,starred,muted,preferences_acquired_at IS NOT NULL known,failure_code FROM slack_conversations WHERE account_id=? ORDER BY conversation_id',
  recipientIdentitiesSql: `
    SELECT 0 priority,user_id nativeId,'slack-user' kind,coalesce(nullif(display_name,''),nullif(real_name,''),handle,user_id) label,
      'slack:'||team_id||':'||user_id value FROM slack_profiles WHERE account_id=@accountId AND is_self=0 AND deactivated=0
    UNION SELECT 1,json_extract(p.value,'$.party.userId'),'slack-user',coalesce(nullif(json_extract(p.value,'$.party.name'),''),json_extract(p.value,'$.party.userId')),json_extract(p.value,'$.party.value')
      FROM slack_messages m,json_each(m.participants_json) p WHERE m.account_id=@accountId AND m.conversation_kind IN ('im','mpim') AND json_extract(p.value,'$.self')=0
      AND NOT EXISTS(SELECT 1 FROM slack_profiles sp WHERE sp.account_id=m.account_id AND sp.user_id=json_extract(p.value,'$.party.userId') AND (sp.is_self=1 OR sp.deactivated=1))
    UNION SELECT 2,dm_user_id,'slack-user',coalesce(nullif(name,''),dm_user_id),'slack:'||team_id||':'||dm_user_id FROM slack_conversations
      JOIN slack_accounts USING(account_id) WHERE account_id=@accountId AND kind='im' AND dm_user_id IS NOT NULL AND dm_user_id<>user_id`,
  descriptorSql:
    'SELECT name label,kind,is_archived archived,selected,unavailable_at unavailable,muted,preferences_acquired_at acquired FROM slack_conversations WHERE account_id=? AND conversation_id=?',
  recipientMembersSql: `SELECT conversation_id id,json_extract(j.value,'$.userId') member FROM slack_messages m,json_each(m.members_json) j
    WHERE m.account_id=? AND m.conversation_kind IN ('im','mpim') AND NOT EXISTS(SELECT 1 FROM slack_messages newer WHERE newer.account_id=m.account_id AND newer.conversation_id=m.conversation_id AND (newer.ts>m.ts OR (newer.ts=m.ts AND newer.record_id>m.record_id)))
    UNION SELECT conversation_id,dm_user_id FROM slack_conversations WHERE account_id=? AND kind='im' AND dm_user_id IS NOT NULL`,
  recipientMembersArgs: (accountId: string) => [accountId, accountId],
  recipientOwnSql:
    'SELECT user_id FROM slack_accounts WHERE account_id=? UNION SELECT user_id FROM slack_profiles WHERE account_id=? AND is_self=1',
  recipientOwnArgs: (accountId: string) => [accountId, accountId],
  recipientNativeColumn: 'user_id',
  recipientChatColumn: 'conversation_id',
  recipientStoreOwn: () => false,
  recipientProof: (db, recipient) => {
    const a = recipient.accountId,
      n = recipient.nativeId;
    if (
      db
        .prepare('SELECT 1 FROM slack_profiles WHERE account_id=? AND user_id=? AND is_self=0 AND deactivated=0')
        .get(a, n)
    )
      return { kind: 'profile', id: n, ordinal: 0, revision: 0 };
    const catalog = db
      .prepare(
        "SELECT conversation_id id FROM slack_conversations WHERE account_id=? AND kind='im' AND dm_user_id=? LIMIT 1",
      )
      .get(a, n) as { id: string } | undefined;
    if (catalog) return { kind: 'catalog', id: catalog.id, ordinal: 0, revision: 0 };
    return db
      .prepare(
        `SELECT 'record' kind,m.record_id id,cast(p.key AS INTEGER) ordinal,r.revision FROM slack_messages m JOIN source_records r ON r.id=m.record_id,json_each(m.participants_json) p
          WHERE m.account_id=? AND m.conversation_kind IN ('im','mpim') AND json_extract(p.value,'$.party.userId')=? AND json_extract(p.value,'$.self')=0 LIMIT 1`,
      )
      .get(a, n) as ReturnType<ChatSourceAdapter['recipientProof']>;
  },
  recipientProofValid: (db, recipient, witness) => {
    const a = recipient.accountId,
      n = recipient.nativeId;
    const own = db.prepare('SELECT user_id FROM slack_accounts WHERE account_id=?').pluck().get(a);
    const profile = db
      .prepare('SELECT is_self,deactivated FROM slack_profiles WHERE account_id=? AND user_id=?')
      .get(a, n) as { is_self: number; deactivated: number } | undefined;
    if (n === own || profile?.is_self || profile?.deactivated) return false;
    if (witness.kind === 'profile') return !!profile;
    if (witness.kind === 'catalog')
      return !!db
        .prepare(
          "SELECT 1 FROM slack_conversations WHERE account_id=? AND conversation_id=? AND kind='im' AND dm_user_id=?",
        )
        .get(a, witness.id, n);
    if (witness.kind === 'record')
      return !!db
        .prepare(
          `SELECT 1 FROM slack_messages m JOIN source_records s ON s.id=m.record_id,json_each(m.participants_json) p WHERE m.record_id=? AND m.account_id=? AND s.revision=? AND m.conversation_kind IN ('im','mpim') AND cast(p.key AS INTEGER)=? AND json_extract(p.value,'$.party.userId')=? AND json_extract(p.value,'$.self')=0`,
        )
        .get(witness.id, a, witness.revision, witness.ordinal, n);
    return false;
  },
  threadCountSql: `SELECT count(*) FROM (${slackRelevantRoots()})`,
  threadRoots: (db, accountId) => slackRoots(db, accountId),
  threadPageDetailSql: `json_array(${threadArm(false, 'count(*)')},${threadArm(true, `coalesce(sum(${slackInboxFacts.unreadSql}),0)`)}+${threadArm(false, `coalesce(sum(${slackInboxFacts.unreadSql}),0)`)})`,
  threadPageSubscribedSql:
    '(SELECT subscribed FROM slack_threads WHERE account_id=@account AND conversation_id=j.value->>0 AND thread_ts=j.value->>1)',
  threadPageSystemSql: ' AND p.system=0',
  threadPageReasonsSql: `(SELECT json_array(coalesce(max(x.mention),0),
      coalesce(max(x.mask&1),0)|coalesce(max(x.mask&2),0)|coalesce(max(x.mask&4),0),
      coalesce(max(x.replied),0),coalesce(max(x.ownParent),0)*coalesce(max(x.answered),0)) FROM (
    ${threadArm(true, `m.mentions_self mention,${broadcastMaskSql} mask,0 replied,m.direction='outgoing' ownParent,0 answered`).slice(1, -1)}
    UNION ALL ${threadArm(false, `m.mentions_self,${broadcastMaskSql},m.direction='outgoing',0,m.direction='incoming'`).slice(1, -1)}) x)`,
  threadFollowTarget: false,
  threadMentionCoverage: (db, accountId) => slackChatMentionCoverage(db, accountId),
  threadShown: (db, ref) =>
    !!db
      .prepare(`SELECT 1 FROM (${slackRelevantRoots(true)}) LIMIT 1`)
      .get({ account: ref.accountId, conversation: ref.nativeConversationId, parent: ref.parentId }),
  threadMembers: (db, ref) => {
    const args = { account: ref.accountId, conversation: ref.nativeConversationId, parent: ref.parentId };
    if (!db.prepare(`SELECT 1 FROM (${slackRelevantRoots(true)}) LIMIT 1`).get(args))
      throw new Error('chat-thread-ineligible');
    const rows = db
      .prepare(
        `SELECT m.record_id id,m.ts native,m.ts 'order',r.revision FROM slack_messages m JOIN source_records r ON r.id=m.record_id AND r.state='live'
      WHERE m.account_id=@account AND m.conversation_id=@conversation AND m.ts=@parent AND m.system=0
      UNION ALL SELECT m.record_id id,m.ts native,m.ts 'order',r.revision FROM slack_messages m JOIN source_records r ON r.id=m.record_id AND r.state='live'
      WHERE m.account_id=@account AND m.conversation_id=@conversation AND m.thread_ts=@parent AND m.ts<>@parent AND m.system=0`,
      )
      .all(args) as Array<{ id: string; native: string; order: string; revision: number }>;
    return { rows, root: args.parent, incomplete: !rows.some((r) => r.native === args.parent) };
  },
  threadCompareOrder: (a, b) => Buffer.compare(Buffer.from(a.order), Buffer.from(b.order)),
  descriptorUsesParties: false,
  descriptorLabel: (db, ref, row, _parties, heading) => slackChatLabel(db, ref, row, heading),
  descriptorMute: (row) =>
    row.muted ? { state: 'permanent' } : { state: row.acquired === null ? 'unknown' : 'unmuted' },
  historyMainClause: (excludeReplies: boolean) =>
    `AND (m.thread_ts IS NULL OR m.thread_ts=m.ts ${excludeReplies ? '' : "OR m.subtype='thread_broadcast'"})`,
  historyCursorValid: (order: string) => /^\d+\.\d{6}$/.test(order),
  historyCursorValue: (order: string) => order,
  discussion: slackDiscussion,
  discussionSupported: true,
  discussionRoot: (_db, _ref, parentId) => parentId,
  threadSubscribed: (db, ref, parentId) =>
    db
      .prepare('SELECT subscribed FROM slack_threads WHERE account_id=? AND conversation_id=? AND thread_ts=?')
      .pluck()
      .get(ref.accountId, ref.nativeConversationId, parentId) as number | undefined,
  followHeld: (db, ref, parentId) =>
    !!db
      .prepare(
        'SELECT 1 FROM slack_messages WHERE account_id=? AND conversation_id=? AND (ts=? OR thread_ts=?) LIMIT 1',
      )
      .get(ref.accountId, ref.nativeConversationId, parentId, parentId),
  coverage: slackSummaries,
  refusal: (db, ref) =>
    db
      .prepare(
        'SELECT failure_code code,failed_at at FROM slack_conversations WHERE account_id=? AND conversation_id=? AND failed_at IS NOT NULL AND failure_code IS NOT NULL',
      )
      .get(ref.accountId, ref.nativeConversationId) as ReturnType<ChatSourceAdapter['refusal']>,
} satisfies ChatSourceAdapter;

/**
 * Slack Threads membership, the one expression the feed, its counts, excerpt eligibility (`threadMembers`) and
 * Inbox's Threads view (`SLACK_FEED_ROOTS`) share (complete-uat-ws03-chat-threads-stars D3):
 * (automatically relevant ∪ followed in Brief) − unfollowed in Brief. Automatic relevance: a direct mention, the
 * user's own reply, an acquired broadcast, or the user's own original that someone else answered. A Brief follow
 * admits a discussion only while its parent or a reply is held, live and non-system. Slack subscriptions never
 * enter it. `target` narrows every arm to `@conversation`/`@parent`.
 */
export function slackRelevantRoots(target = false): string {
  const live = "JOIN source_records r ON r.id=m.record_id AND r.state='live'";
  const targetClause = target ? ' AND m.conversation_id=@conversation AND coalesce(m.thread_ts,m.ts)=@parent' : '';
  const discussion = SLACK_HELD_DISCUSSION_SQL;
  const auto = `SELECT m.conversation_id native,coalesce(m.thread_ts,m.ts) parentId FROM slack_messages m INDEXED BY slack_chat_direct_mentions ${live}
    WHERE m.account_id=@account AND ${SLACK_DIRECT_MENTION_SQL} AND m.system=0 AND ${discussion}${targetClause}
    UNION SELECT m.conversation_id native,m.thread_ts parentId FROM slack_messages m INDEXED BY slack_chat_outgoing_replies ${live}
    WHERE m.account_id=@account AND m.direction='outgoing' AND m.system=0 AND m.thread_ts IS NOT NULL AND m.thread_ts<>m.ts${targetClause}
    UNION SELECT m.conversation_id native,coalesce(m.thread_ts,m.ts) parentId FROM slack_chat_mentions f INDEXED BY slack_chat_broadcasts
    JOIN slack_messages m ON m.record_id=f.record_id ${live}
    WHERE f.account_id=@account AND f.broadcast_mask>0 AND f.policy=1 AND f.revision=r.revision AND f.input_hash=r.input_hash
      AND m.account_id=@account AND m.system=0 AND m.conversation_kind IN ('channel','private') AND ${discussion}${targetClause}
    UNION SELECT m.conversation_id native,m.ts parentId FROM slack_messages m INDEXED BY slack_chat_outgoing_roots ${live}
    WHERE m.account_id=@account AND m.direction='outgoing' AND m.system=0 AND (m.thread_ts IS NULL OR m.thread_ts=m.ts)
      ${target ? 'AND m.conversation_id=@conversation AND m.ts=@parent ' : ''}AND ${heldReplySql(" AND reply.direction='incoming'")}`;
  const follows = `SELECT o.conversation_id native,o.parent_id parentId FROM chat_follow_overrides o
    WHERE o.account_id=@account AND o.source='slack' AND o.followed=1${target ? ' AND o.conversation_id=@conversation AND o.parent_id=@parent' : ''}
      AND (EXISTS (SELECT 1 FROM slack_messages m ${live} WHERE m.account_id=@account AND m.conversation_id=o.conversation_id
          AND m.ts=o.parent_id AND m.system=0)
        OR EXISTS (SELECT 1 FROM slack_messages m INDEXED BY ${SLACK_THREAD_INDEX} ${live} WHERE m.account_id=@account
          AND m.conversation_id=o.conversation_id AND m.thread_ts=o.parent_id AND m.thread_ts IS NOT NULL AND m.ts<>o.parent_id AND m.system=0))`;
  return `SELECT x.native,x.parentId FROM (${auto} UNION ${follows}) x WHERE NOT EXISTS (SELECT 1 FROM chat_follow_overrides u
    WHERE u.account_id=@account AND u.conversation_id=x.native AND u.parent_id=x.parentId AND u.source='slack' AND u.followed=0)`;
}

const live = (alias: string): string => `JOIN source_records live ON live.id=${alias}.record_id AND live.state='live'`;
/**
 * One Slack account's relevant roots, each with its newest held message
 * (refactoring-roadmap-2026-10 R3): the held members of every root (the parent
 * and its replies, each over its own index) are read once and grouped. Reply
 * and unread counts are read for the listed roots only (pageFacts): counting
 * them for every root cost more than the page's statements it replaced.
 */
function slackRoots(
  db: Db,
  accountId: string,
): Array<{ nativeConversationId: string; parentId: string; newest: number }> {
  return db
    .prepare(
      `WITH roots AS MATERIALIZED (${slackRelevantRoots()}),
  members AS (
    SELECT r.native,r.parentId,m.timestamp FROM roots r
    CROSS JOIN slack_messages m ON m.account_id=@account AND m.conversation_id=r.native AND m.ts=r.parentId ${live('m')}
    WHERE m.system=0
    UNION ALL SELECT r.native,r.parentId,m.timestamp FROM roots r
    CROSS JOIN slack_messages m INDEXED BY ${SLACK_THREAD_INDEX} ON m.account_id=@account AND m.conversation_id=r.native
      AND m.thread_ts=r.parentId AND m.thread_ts IS NOT NULL AND m.ts<>r.parentId ${live('m')}
    WHERE m.system=0),
  facts AS MATERIALIZED (SELECT native,parentId,max(timestamp) newest FROM members GROUP BY native,parentId)
  SELECT r.native nativeConversationId,r.parentId,coalesce(f.newest,0) newest
  FROM roots r LEFT JOIN facts f ON f.native=r.native AND f.parentId=r.parentId`,
    )
    .all({ account: accountId }) as Array<{ nativeConversationId: string; parentId: string; newest: number }>;
}
