import { WHATSAPP_CHAT } from '../../messageTables';
import { whatsappSummaries } from '../../whatsapp/whatsappInspection';
import { chatLabel } from '../../contacts/recordContacts';
import { cleanText } from '../../source/inspectionHelpers';
import { cleanTextOrNull, normalizeInspectionFile } from '../../source/inspectionHelpers';
import { localRecipientProof, localRecipientProofValid } from './localRecipient';
import { whatsappInboxFacts } from './whatsappInbox';
import type { ChatDetailAdapter } from './detailTypes';
import type { WhatsappAttachmentItem, WhatsappDetail } from '../../../shared/web/sourceInspection';
import { contactByIdentity, directCounterpart } from '../../contacts/recordContacts';
import { withReactionRequests } from '../../reactions/reactionMerge';

const whatsappDetails = {
  attachmentsSql: `SELECT a.record_id,a.id,a.media_type mediaType,coalesce(a.filename,'') filename,coalesce(a.mime_type,'') mimeType,a.declared_size size,d.byte_count bytes,d.state,d.error_code error
        FROM whatsapp_attachments a JOIN whatsapp_attachment_downloads d ON d.attachment_id=a.id WHERE a.record_id IN ($IDS) ORDER BY a.record_id,a.ordinal`,
  partiesSql: `SELECT record_id,role,is_self self,name,value,NULL handle FROM whatsapp_message_participants WHERE record_id IN ($IDS) ORDER BY record_id,ordinal`,
  reactionsSql: `SELECT record_id,emoji,is_self self,name,value,created_at timestamp FROM whatsapp_reactions WHERE record_id IN ($IDS) ORDER BY record_id,ordinal`,
  factsExtraSql:
    'edited_at editedAt,deleted_at deletedAt,deletion_reason deletionReason,forwarded,quoted_message_id quotedId,album_key albumKey,hd_of_key hdOfKey',
  chatSql: null,
  quotesSql: `SELECT m.record_id,q.record_id source_id,q.normalized_preview preview,(q.deleted_at IS NOT NULL) deleted,
    (SELECT CASE WHEN p.is_self=1 THEN 'Me' ELSE coalesce(p.name,p.value) END FROM whatsapp_message_participants p WHERE p.record_id=q.record_id AND p.role='sender' LIMIT 1) sender,
    (SELECT p.value FROM whatsapp_message_participants p WHERE p.record_id=q.record_id AND p.role='sender' AND p.is_self=0 LIMIT 1) senderValue
    FROM whatsapp_messages m JOIN whatsapp_messages q ON q.account_id=m.account_id AND q.chat_jid=m.chat_jid AND q.message_id=m.quoted_message_id WHERE m.record_id IN ($IDS)`,
  prepareSlackReactions: () => ({ reactions: new Map(), names: undefined }),
  buildDetail: ({
    db,
    conversation,
    message,
    m,
    people,
    sourceFiles,
    parties,
    reactions,
    quotes,
    quoteContacts,
    reactionRequests,
    base,
  }) => {
    const q = quotes[0];
    const detail = {
      ...base,
      source: 'whatsapp',
      chat: {
        name: conversation.label,
        kind: conversation.kind === 'direct' ? 'direct' : 'group',
        contact: conversation.kind === 'direct' ? directCounterpart(people?.parties ?? []) : null,
      },
      participants: parties.map((p) => ({
        role: p.role,
        self: !!p.self,
        name: p.self ? null : cleanTextOrNull(p.name),
        address: cleanText(p.value ?? ''),
        contact: p.self ? null : (people?.contactOf(p.value) ?? null),
      })),
      quoted:
        message.deleted || !m.quotedId
          ? null
          : {
              messageId: m.quotedId,
              sender: cleanTextOrNull(q?.sender ?? null),
              senderAddress: cleanTextOrNull(q?.senderValue ?? null),
              senderContact: q ? (quoteContacts.get(q.source_id)?.contactOf(q.senderValue) ?? null) : null,
              preview: q && !q.deleted ? cleanText(q.preview).slice(0, 4096) : null,
            },
      forwarded: !!m.forwarded,
      editedAt: m.editedAt,
      deleted: message.deleted ? { at: m.deletedAt!, reason: m.deletionReason } : null,
      reactions: message.deleted
        ? []
        : reactions.map((r) => ({
            emoji: cleanText(r.emoji),
            sender: r.self ? 'Me' : cleanText(r.name ?? r.value ?? ''),
            self: !!r.self,
            contact: r.self ? null : (people?.contactOf(r.value) ?? contactByIdentity(db, r.value)),
            timestamp: r.timestamp,
          })),
      attachments: message.deleted ? [] : (sourceFiles as WhatsappAttachmentItem[]).map(normalizeInspectionFile),
      albumKey: m.albumKey ?? null,
      hdOfKey: m.hdOfKey ?? null,
    } satisfies WhatsappDetail;
    return withReactionRequests(detail, reactionRequests.get(message.id));
  },
} satisfies ChatDetailAdapter;
import type { ChatSourceAdapter } from './types';

export const whatsappChatAdapter: ChatSourceAdapter = {
  source: 'whatsapp',
  details: whatsappDetails,
  ...WHATSAPP_CHAT,
  ...whatsappInboxFacts,
  directionSql: 'm.direction',
  parentColumn: 'm.quoted_message_id',
  replyCount: 'NULL',
  liveSystemWhere: '',
  catalogTable: 'whatsapp_chats',
  catalogNative: 'chat_jid',
  catalogLabel: 'name',
  catalogKind: 'kind',
  recentKind: "CASE WHEN c.kind='group' THEN 'group' ELSE 'direct' END",
  recentOrder: 'm.timestamp*1000',
  catalogSignatureSql: `SELECT c.chat_jid,c.kind,c.name,c.mute_state,c.mute_until,
      (SELECT group_concat(jid,'|') FROM (SELECT jid FROM whatsapp_chat_members m
        WHERE m.account_id=c.account_id AND m.chat_jid=c.chat_jid ORDER BY ordinal)) members
      FROM whatsapp_chats c WHERE c.account_id=? ORDER BY c.chat_jid`,
  recipientIdentitiesSql: `
    SELECT 0 priority,p.jid nativeId,p.kind,coalesce(nullif(p.name,''),p.value) label,p.value FROM whatsapp_message_participants p JOIN whatsapp_messages m USING(record_id)
      WHERE m.account_id=@accountId AND p.is_self=0
      AND NOT EXISTS(SELECT 1 FROM whatsapp_message_participants me JOIN whatsapp_messages mm USING(record_id) WHERE mm.account_id=@accountId AND me.is_self=1 AND me.jid=p.jid)
      AND NOT EXISTS(SELECT 1 FROM whatsapp_stores s WHERE s.account_id=@accountId AND (s.own_jid=p.jid OR s.own_lid=p.jid))
    UNION SELECT 1,cm.jid,cm.kind,coalesce(nullif(cm.name,''),cm.value),cm.value FROM whatsapp_chat_members cm WHERE cm.account_id=@accountId
      AND NOT EXISTS(SELECT 1 FROM whatsapp_message_participants me JOIN whatsapp_messages mm USING(record_id) WHERE mm.account_id=@accountId AND me.is_self=1 AND me.jid=cm.jid)
      AND NOT EXISTS(SELECT 1 FROM whatsapp_stores s WHERE s.account_id=@accountId AND (s.own_jid=cm.jid OR s.own_lid=cm.jid))`,
  descriptorSql:
    'SELECT name label,kind,0 archived,1 selected,NULL unavailable,mute_state,mute_until FROM whatsapp_chats WHERE account_id=? AND chat_jid=?',
  recipientMembersSql: 'SELECT chat_jid id,jid member FROM whatsapp_chat_members WHERE account_id=?',
  recipientMembersArgs: (accountId: string) => [accountId],
  recipientOwnSql:
    'SELECT DISTINCT p.jid FROM whatsapp_message_participants p JOIN whatsapp_messages m USING(record_id) WHERE m.account_id=? AND p.is_self=1 UNION SELECT own_jid FROM whatsapp_stores WHERE account_id=? UNION SELECT own_lid FROM whatsapp_stores WHERE account_id=?',
  recipientOwnArgs: (accountId: string) => [accountId, accountId, accountId],
  recipientNativeColumn: 'jid',
  recipientChatColumn: 'chat_jid',
  recipientStoreOwn: (db, accountId, nativeId) =>
    !!db
      .prepare('SELECT 1 FROM whatsapp_stores WHERE account_id=? AND (own_jid=? OR own_lid=?)')
      .get(accountId, nativeId, nativeId),
  recipientProof: (db, recipient) => localRecipientProof(db, recipient, whatsappChatAdapter),
  recipientProofValid: (db, recipient, witness) =>
    localRecipientProofValid(db, recipient, witness, whatsappChatAdapter),
  threadCountSql: null,
  threadRoots: () => [],
  threadPageDetailSql: '',
  threadPageSubscribedSql: 'NULL',
  threadPageSystemSql: '',
  threadPageReasonsSql: 'NULL',
  threadFollowTarget: false,
  threadMentionCoverage: () => null,
  threadMembers: () => {
    throw new Error('chat-thread-ineligible');
  },
  threadCompareOrder: () => 0,
  descriptorUsesParties: true,
  descriptorLabel: (_db, ref, row, parties, heading) =>
    chatLabel(
      parties,
      { kind: row.kind === 'direct' ? 'direct' : 'group', name: row.kind === 'group' ? row.label || null : null },
      cleanText(row.label || ref.nativeConversationId),
      heading,
    )!,
  descriptorMute: (row) =>
    row.mute_state === 'until' && row.mute_until !== null && row.mute_until !== undefined
      ? { state: 'until', until: row.mute_until }
      : { state: row.mute_state === 'unmuted' || row.mute_state === 'permanent' ? row.mute_state : 'unknown' },
  historyMainClause: () => '',
  historyCursorValid: (order: string) => Number.isSafeInteger(Number(order)),
  historyCursorValue: (order: string) => Number(order),
  discussion: () => {
    throw new Error('chat-discussion-unsupported');
  },
  discussionSupported: false,
  discussionRoot: () => {
    throw new Error('chat-discussion-unsupported');
  },
  threadSubscribed: () => undefined,
  followHeld: () => false,
  coverage: (db) => whatsappSummaries(db),
  refusal: () => undefined,
} satisfies ChatSourceAdapter;
