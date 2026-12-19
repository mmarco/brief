import { IMESSAGE_CHAT, imessageDiscussion, imessageDiscussionRoot } from '../chatImessage';
import { imessageSummaries } from '../../source/sourceInspection';
import { chatLabel, contactByIdentity, directCounterpart } from '../../contacts/recordContacts';
import { contactName } from '../../../shared/web/sourceInspection';
import { storedPhone } from '../../../shared/node/phone';
import { cleanText } from '../../source/inspectionHelpers';
import { cleanTextOrNull, normalizeInspectionFile } from '../../source/inspectionHelpers';
import { localRecipientProof, localRecipientProofValid } from './localRecipient';
import { imessageInboxFacts } from './imessageInbox';
import type { Db } from '../../index';
import type { ChatDetailAdapter } from './detailTypes';
import type { ImessageDetail, MessageAttachment } from '../../../shared/web/sourceInspection';

const imessageDetails = {
  attachmentsSql: `SELECT a.record_id,a.id,coalesce(nullif(a.transfer_name,''),a.filename) filename,coalesce(a.mime_type,a.uti,'') mimeType,a.declared_size size,d.byte_count bytes,d.state,d.error_code error
        FROM imessage_attachments a JOIN imessage_attachment_copies d ON d.attachment_id=a.id WHERE a.record_id IN ($IDS) ORDER BY a.record_id,a.ordinal`,
  partiesSql: `SELECT record_id,role,is_self self,NULL name,value,handle FROM imessage_message_participants WHERE record_id IN ($IDS) ORDER BY record_id,ordinal`,
  reactionsSql: `SELECT record_id,emoji,type,sender_handle sender,direction,created_at timestamp FROM imessage_reactions WHERE record_id IN ($IDS) ORDER BY record_id,ordinal`,
  factsExtraSql: 'service,receiving_handle receivingHandle,reply_to_guid replyTo',
  chatSql:
    'SELECT display_name chatName,identifier,is_group isGroup,service FROM imessage_chats WHERE account_id=? AND chat_guid=?',
  quotesSql: null,
  prepareSlackReactions: () => ({ reactions: new Map(), names: undefined }),
  buildDetail: ({ db, m, people, sourceFiles, parties, reactions, chat, base }) =>
    ({
      ...base,
      source: 'imessage',
      chat: chat
        ? {
            name: cleanText(chat.chatName),
            identifier: cleanText(chat.identifier),
            isGroup: !!chat.isGroup,
            service: cleanText(chat.service),
            receivingHandle: cleanTextOrNull(m.receivingHandle),
            contact: chat.isGroup ? null : directCounterpart(people?.parties ?? []),
          }
        : null,
      participants: parties.map((p) => ({
        role: p.role,
        self: !!p.self,
        address: cleanText(p.handle === p.value || !p.value ? (p.handle ?? '') : `${p.handle} (${p.value})`),
        contact: p.self ? null : (people?.contactOf(p.value, p.handle) ?? null),
      })),
      reactions: reactions.map((r) => ({
        emoji: cleanText(r.emoji),
        type: cleanText(r.type),
        sender: r.sender === null ? 'Me' : cleanText(r.sender),
        contact: r.sender === null ? null : (people?.contactOf(r.sender) ?? contactByIdentity(db, r.sender)),
        direction: r.direction,
        timestamp: r.timestamp,
      })),
      attachments: (sourceFiles as MessageAttachment[]).map(normalizeInspectionFile),
      replyTo: m.replyTo,
    }) satisfies ImessageDetail,
} satisfies ChatDetailAdapter;
import type { ChatSourceAdapter } from './types';

export const imessageChatAdapter: ChatSourceAdapter = {
  source: 'imessage',
  details: imessageDetails,
  ...IMESSAGE_CHAT,
  ...imessageInboxFacts,
  directionSql: 'm.direction',
  parentColumn: IMESSAGE_CHAT.parent,
  replyCount: 'NULL',
  liveSystemWhere: '',
  catalogTable: 'imessage_chats',
  catalogNative: 'chat_guid',
  catalogLabel: "coalesce(nullif(display_name,''),identifier)",
  catalogKind: "CASE WHEN is_group=1 THEN 'group' ELSE 'direct' END",
  recentKind: "CASE WHEN c.is_group=1 THEN 'group' ELSE 'direct' END",
  recentOrder: 'm.timestamp*1000',
  catalogSignatureSql:
    'SELECT chat_guid,display_name,identifier,is_group FROM imessage_chats WHERE account_id=? ORDER BY chat_guid',
  recipientIdentitiesSql: `
    SELECT 0 priority,p.value nativeId,p.kind,p.value label,p.value FROM imessage_message_participants p JOIN imessage_messages m USING(record_id)
      WHERE m.account_id=@accountId AND p.is_self=0 AND p.kind IN ('phone','email')
      AND NOT EXISTS(SELECT 1 FROM imessage_message_participants me JOIN imessage_messages mm USING(record_id) WHERE mm.account_id=@accountId AND me.is_self=1 AND me.value=p.value)
    UNION SELECT 1,cm.value,cm.kind,cm.value,cm.value FROM imessage_chat_members cm WHERE cm.account_id=@accountId AND cm.kind IN ('phone','email')
      AND NOT EXISTS(SELECT 1 FROM imessage_message_participants me JOIN imessage_messages mm USING(record_id) WHERE mm.account_id=@accountId AND me.is_self=1 AND me.value=cm.value)`,
  descriptorSql:
    "SELECT coalesce(nullif(display_name,''),identifier) label,display_name,identifier,CASE WHEN is_group=1 THEN 'group' ELSE 'direct' END kind,0 archived,1 selected,NULL unavailable FROM imessage_chats WHERE account_id=? AND chat_guid=?",
  recipientMembersSql: 'SELECT chat_guid id,value member FROM imessage_chat_members WHERE account_id=?',
  recipientMembersArgs: (accountId: string) => [accountId],
  recipientOwnSql:
    'SELECT DISTINCT p.value FROM imessage_message_participants p JOIN imessage_messages m USING(record_id) WHERE m.account_id=? AND p.is_self=1 AND p.value IS NOT NULL',
  recipientOwnArgs: (accountId: string) => [accountId],
  recipientNativeColumn: 'value',
  recipientChatColumn: 'chat_guid',
  recipientStoreOwn: () => false,
  recipientProof: (db, recipient) => localRecipientProof(db, recipient, imessageChatAdapter),
  recipientProofValid: (db, recipient, witness) =>
    localRecipientProofValid(db, recipient, witness, imessageChatAdapter),
  threadCountSql:
    "SELECT count(*) FROM chat_follow_overrides WHERE account_id=@account AND source='imessage' AND followed=1",
  threadRoots: (db, accountId) => {
    if (
      !db
        .prepare("SELECT 1 FROM chat_follow_overrides WHERE account_id=? AND source='imessage' AND followed=1 LIMIT 1")
        .get(accountId)
    )
      return [];
    return imessageFollowedRoots(db, accountId).map((r) => ({
      nativeConversationId: r.native,
      parentId: r.parentId,
      newest: r.newest,
      members: JSON.parse(r.members) as string[],
    }));
  },
  threadPageDetailSql: `(SELECT json_array(count(CASE WHEN m.guid<>j.value->>2 THEN 1 END),coalesce(sum(${imessageInboxFacts.unreadSql}),0))
    FROM imessage_messages m JOIN source_records live ON live.id=m.record_id AND live.state='live' WHERE m.account_id=@account AND m.chat_guid=j.value->>0
    AND (m.record_id IN (SELECT value FROM json_each(j.value->>3)) OR m.guid=j.value->>2))`,
  threadPageSubscribedSql: 'NULL',
  threadPageSystemSql: '',
  threadPageReasonsSql: 'NULL',
  threadFollowTarget: true,
  threadMentionCoverage: () => null,
  threadMembers: (db, ref) => {
    const parent = ref.parentId;
    const args = { account: ref.accountId, conversation: ref.nativeConversationId, parent };
    const discussion = imessageDiscussionRoot(db, ref, parent);
    if (
      !db
        .prepare(
          `SELECT 1 FROM chat_follow_overrides WHERE account_id=@account AND source='imessage' AND conversation_id=@conversation AND parent_id=@parent AND followed=1`,
        )
        .get(args)
    )
      throw new Error('chat-thread-ineligible');
    const rows = db
      .prepare(
        `${imessageRoots(true, true)} SELECT m.record_id id,m.guid native,CAST(m.timestamp AS TEXT) 'order',r.revision
    FROM imessage_messages m JOIN source_records r ON r.id=m.record_id AND r.state='live' WHERE m.account_id=@account AND m.chat_guid=@conversation AND
    (m.record_id IN (SELECT id FROM members WHERE native=@conversation AND parentId=@parent) OR m.guid=@root)`,
      )
      .all({ ...args, root: discussion.root }) as Array<{
      id: string;
      native: string;
      order: string;
      revision: number;
    }>;
    return { rows, root: discussion.root, incomplete: discussion.incomplete };
  },
  threadCompareOrder: (a, b) => Number(a.order) - Number(b.order),
  descriptorUsesParties: true,
  descriptorLabel: (db, ref, row, parties, heading) => {
    let label = chatLabel(
      parties,
      {
        kind: row.kind === 'direct' ? 'direct' : 'group',
        name: row.kind === 'group' ? row.display_name || null : null,
      },
      cleanText(row.label || ref.nativeConversationId),
      heading,
    )!;
    if (row.kind === 'direct' && row.identifier) {
      const identity = row.identifier.includes('@')
        ? row.identifier.trim().toLowerCase()
        : storedPhone(row.identifier, '');
      const contact = contactByIdentity(db, identity);
      label = contactName(contact) ?? label;
      if (contact && identity) heading.participants = [{ identity, text: label, contact }];
    }
    return label;
  },
  // The pinned imsg contract does not expose mute evidence.
  descriptorMute: () => ({ state: 'unsupported' }),
  historyMainClause: (excludeReplies: boolean) =>
    excludeReplies
      ? 'AND (m.thread_originator_guid IS NULL OR m.thread_originator_guid=m.guid) AND (m.reply_to_guid IS NULL OR m.reply_to_guid=m.guid)'
      : '',
  historyCursorValid: (order: string) => Number.isSafeInteger(Number(order)),
  historyCursorValue: (order: string) => Number(order),
  discussion: imessageDiscussion,
  discussionSupported: true,
  discussionRoot: (db, ref, parentId) => imessageDiscussionRoot(db, ref, parentId).root,
  threadSubscribed: () => undefined,
  followHeld: (db, ref, parentId) =>
    !!db
      .prepare(
        'SELECT 1 FROM imessage_messages WHERE account_id=? AND chat_guid=? AND (guid=? OR reply_to_guid=? OR thread_originator_guid=?) LIMIT 1',
      )
      .get(ref.accountId, ref.nativeConversationId, parentId, parentId, parentId),
  coverage: (db) => imessageSummaries(db),
  refusal: () => undefined,
} satisfies ChatSourceAdapter;

export function imessageRoots(followed: boolean, target = false): string {
  const account = '@account';
  const saved = `SELECT conversation_id,parent_id FROM chat_follow_overrides WHERE account_id=${account} AND source='imessage' AND followed=1${target ? ' AND conversation_id=@conversation' : ''}`;
  const candidates = followed
    ? `followed_walk(native,guid,depth) AS (
    SELECT conversation_id,parent_id,0 FROM (${saved})
    UNION SELECT w.native,m.guid,w.depth+1 FROM followed_walk w CROSS JOIN imessage_messages m INDEXED BY imessage_thread_guid
      ON m.account_id=${account} AND m.chat_guid=w.native AND m.thread_originator_guid=w.guid
      WHERE w.depth<=100 AND m.thread_originator_guid<>m.guid
    UNION SELECT w.native,m.guid,w.depth+1 FROM followed_walk w CROSS JOIN imessage_messages m INDEXED BY imessage_reply_guid
      ON m.account_id=${account} AND m.chat_guid=w.native AND m.reply_to_guid=w.guid
      WHERE w.depth<=100 AND (m.thread_originator_guid IS NULL OR m.thread_originator_guid=m.guid) AND m.guid<>w.guid
  ),followed_candidates AS MATERIALIZED (SELECT DISTINCT native,guid FROM followed_walk),`
    : '';
  const messages = followed
    ? `followed_candidates c CROSS JOIN imessage_messages m INDEXED BY imessage_native_guid ON m.account_id=${account} AND m.chat_guid=c.native AND m.guid=c.guid`
    : 'imessage_messages m';
  return `WITH RECURSIVE ${candidates} chains(id,native,parentId,depth,path) AS (
  SELECT m.record_id,m.chat_guid,coalesce(nullif(m.thread_originator_guid,m.guid),m.reply_to_guid,m.guid),0,json_array(m.guid)
  FROM ${messages} JOIN source_records r ON r.id=m.record_id AND r.state='live' WHERE m.account_id=${account} AND (m.reply_to_guid IS NOT NULL OR m.thread_originator_guid IS NOT NULL)
  UNION ALL SELECT ch.id,ch.native,coalesce(nullif(p.thread_originator_guid,p.guid),p.reply_to_guid,p.guid),ch.depth+1,json_insert(ch.path,'$[#]',p.guid)
  FROM chains ch CROSS JOIN imessage_messages p INDEXED BY imessage_native_guid ON p.account_id=${account} AND p.chat_guid=ch.native AND p.guid=ch.parentId
  WHERE ch.depth<100 AND NOT EXISTS(SELECT 1 FROM json_each(ch.path) seen WHERE seen.value=p.guid)
      ),ranked AS (SELECT *,row_number() OVER(PARTITION BY id ORDER BY depth DESC) rank FROM chains),leaves AS MATERIALIZED (SELECT id,native,parentId FROM ranked WHERE rank=1),
      roots AS MATERIALIZED (${followed ? '' : 'SELECT DISTINCT native,parentId FROM leaves UNION '}SELECT conversation_id native,parent_id parentId FROM (${saved})),
      members AS MATERIALIZED (
  SELECT native,parentId,id FROM leaves
  UNION SELECT roots.native,roots.parentId,p.record_id FROM roots JOIN imessage_messages p ON p.account_id=${account} AND p.chat_guid=roots.native AND p.guid=roots.parentId
      )`;
}

/** One iMessage account's followed roots, each with its newest live member and the members' record ids. */
function imessageFollowedRoots(
  db: Db,
  accountId: string,
): Array<{ native: string; parentId: string; newest: number; members: string }> {
  return db
    .prepare(
      `${imessageRoots(true)} SELECT roots.native,roots.parentId,coalesce(max(coalesce(m.timestamp,0)),0) newest,
  json_group_array(m.record_id) FILTER (WHERE m.record_id IS NOT NULL) members
  FROM roots LEFT JOIN members ON members.native=roots.native AND members.parentId=roots.parentId
  LEFT JOIN imessage_messages m ON m.record_id=members.id AND EXISTS(SELECT 1 FROM source_records r WHERE r.id=m.record_id AND r.state='live')
  GROUP BY roots.native,roots.parentId`,
    )
    .all({ account: accountId }) as Array<{ native: string; parentId: string; newest: number; members: string }>;
}
