import { readTeamsView } from '../teams/teamsReads';
import { teamsCitation } from '../teams/teamsAsk';
import { readChatHistory } from '../chat/chatConversations';
import type { Db } from '../index';
import type { AskContentTarget } from '../../shared/web/askThreadReader';
import type { SourceRecord } from '../source/sourceRecords';
import { slackRepository } from '../slack/slack';
import type { AskThreadSelection, AskThreadTargetResult } from '../../shared/web/askThreadReader';
import { getChatSourceOnHeadBranch } from './chats';
import { getSourceRecord } from '../source/sourceRecords';
import { visibleInboxAccounts } from '../inbox/inboxMembership';
import { sourceAccountKey } from '../source/sourceAccounts';
import { isSlackProfileRecord } from '../cardRecords';
import { getAppleSourceCard, appleSourceCardDetail } from '../apple/appleContactsCards';
import { getGoogleSourceCard, googleSourceCardDetail } from '../google/googleContactsCards';
import { getContactForSourceCard } from '../contacts/contactRelations';
import { isContentBrowsable, getSourceLifecycle } from '../source/sourceLifecycle';
import { getCurrentSourceVersion, readSourceVersion } from '../source/sourceVersions';

function readCurrentCard(db: Db, record: SourceRecord): AskContentTarget['card'] {
  if (record.kind !== 'apple-contacts' && record.kind !== 'google-contacts' && !isSlackProfileRecord(db, record.id))
    return;
  const contactId = getContactForSourceCard(db, record.id);
  const ref = record.state === 'live' ? null : getCurrentSourceVersion(db, record.id);
  const retained = ref ? readSourceVersion(db, ref)?.value.payload : undefined;
  if (retained && (retained.source !== record.kind || retained.nativeKey !== record.native_key)) return;
  if (record.kind === 'apple-contacts') {
    const detail =
      retained?.source === 'apple-contacts'
        ? appleSourceCardDetail(
            {
              id: record.id,
              accountId: record.account_id,
              nativeKey: record.native_key,
              displayName: retained.displayName,
            },
            retained,
          )
        : record.state === 'live'
          ? getAppleSourceCard(db, record.id)
          : null;
    return detail ? { source: 'apple-contacts', detail, contactId } : undefined;
  }
  if (record.kind === 'google-contacts') {
    const detail =
      retained?.source === 'google-contacts'
        ? googleSourceCardDetail(
            {
              id: record.id,
              accountId: record.account_id,
              nativeKey: record.native_key,
              displayName: retained.displayName,
              modifiedAt: retained.modifiedAt,
            },
            retained,
          )
        : record.state === 'live'
          ? getGoogleSourceCard(db, record.account_id, record.id)
          : null;
    return detail ? { source: 'google-contacts', detail, contactId } : undefined;
  }
  if (record.kind !== 'slack' || !isSlackProfileRecord(db, record.id)) return;
  const payload = retained ?? (record.state === 'live' ? slackRepository.readStored(db, record)?.payload : undefined);
  if (payload?.source !== 'slack' || payload.type !== 'profile') return;
  return {
    source: 'slack',
    contactId,
    detail: {
      id: record.id,
      nativeKey: record.native_key,
      displayName: payload.displayName?.trim() || payload.realName?.trim() || payload.handle || payload.userId,
      fields: [
        ['Full name', payload.realName],
        ['Display name', payload.displayName],
        ['Handle', payload.handle],
        ['Job title', payload.jobTitle],
        ['Email', payload.email],
        ['Phone', payload.phone],
        ['Bot', payload.bot ? 'Yes' : 'No'],
        ['Deactivated', payload.deactivated ? 'Yes' : 'No'],
        ['External', payload.external ? 'Yes' : 'No'],
      ].flatMap(([label, value]) => (label && value ? [{ label, value }] : [])),
    },
  };
}

/** Resolve committed held history; Inbox membership is deliberately not an authorization rule here. */
export function resolveAskThreadTarget(db: Db, selection: AskThreadSelection): AskThreadTargetResult {
  return db.transaction((): AskThreadTargetResult => {
    const item = getChatSourceOnHeadBranch(db, selection.chatId, selection.itemId, selection.headMessageId);
    if (!item) return { kind: 'unavailable', reason: 'selection-unavailable' };
    // Deleted from Brief (a local purge or an accepted account Delete): no live thread and no saved-copy fallback.
    if (item.lifecycle === 'deleted-from-brief') return { kind: 'unavailable', reason: 'record-purged' };
    const source = item.entry.source;
    if (source === 'teams') {
      const row = teamsCitation(db, item.contentId);
      if (
        !row ||
        (selection.recordId && selection.recordId !== item.contentId) ||
        Math.max(1, row.revision) !== item.entry.sentRevision
      )
        return { kind: 'unavailable', reason: 'record-unavailable' };
      const { account, conversation, message, parent, revision } = row;
      const { messages } = readTeamsView(db, {
        account,
        conversation,
        direct: true,
        around: message,
        ...(parent ? { root: parent } : {}),
      });
      if (!messages.some((m) => m.id === message && m.revision === revision))
        return { kind: 'unavailable', reason: 'record-unavailable' };
      const conversationRef = {
        source: 'teams' as const,
        accountId: row.accountId,
        nativeConversationId: conversation,
      };
      const history = readChatHistory(db, {
        conversation: conversationRef,
        aroundId: row.recordId,
        ...(parent ? { parentId: parent } : {}),
      }).messages;
      return {
        kind: 'teams',
        target: {
          account,
          conversation,
          message,
          parent,
          revision,
          name: row.name,
          messages,
          conversationRef,
          history,
          recordId: row.recordId,
        },
      };
    }
    const reference = item.reference ?? item.entry.reference;
    if (!reference || sourceAccountKey(db, reference.accountId) === undefined)
      return { kind: 'unavailable', reason: 'source-unavailable' };
    const record = getSourceRecord(db, item.contentId);
    if (
      !record ||
      !isContentBrowsable(db, record) ||
      record.account_id !== reference.accountId ||
      record.kind !== source ||
      record.kind !== reference.source ||
      record.id !== reference.recordId
    )
      return { kind: 'unavailable', reason: 'record-unavailable' };
    if (
      record.state !== 'live' ||
      !['gmail', 'apple-mail', 'outlook-mail', 'imessage', 'whatsapp', 'slack'].includes(source) ||
      (source === 'slack' && isSlackProfileRecord(db, record.id))
    ) {
      if (selection.recordId && selection.recordId !== record.id)
        return { kind: 'unavailable', reason: 'record-unavailable' };
      const card = readCurrentCard(db, record);
      const status = getSourceLifecycle(db, record.id);
      if ((source === 'apple-contacts' || source === 'google-contacts' || isSlackProfileRecord(db, record.id)) && !card)
        return { kind: 'unavailable', reason: 'record-unavailable' };
      return {
        kind: 'content',
        target: {
          recordId: record.id,
          source: record.kind,
          accountId: record.account_id,
          ...(status && status.state !== 'current' ? { sourceStatus: status } : {}),
          ...(card ? { card } : {}),
          accountLabel: db
            .prepare('SELECT coalesce(label,account_key) FROM source_accounts WHERE id=?')
            .pluck()
            .get(record.account_id) as string,
        },
      };
    }
    if (!visibleInboxAccounts(db).some((a) => a.id === reference.accountId && a.source === source))
      return { kind: 'unavailable', reason: 'source-unavailable' };
    const target = heldThreadTarget(db, record.id, selection.recordId ?? record.id);
    return target ? { kind: 'thread', target } : { kind: 'unavailable', reason: 'record-unavailable' };
  })();
}
import type { AskThreadChatHistoryRequest, AskThreadEmailHistoryRequest } from '../../shared/web/askThreadReader';
import { heldThreadTarget, readHeldChatHistory, readHeldEmailHistory } from '../inbox/heldThreadHistory';
import { requireSource } from '../../source/contract';

export function readAskThreadChatHistory(db: Db, request: AskThreadChatHistoryRequest) {
  return db.transaction(() => {
    const result = resolveAskThreadTarget(db, request);
    requireSource(result.kind === 'thread', 'ask-thread-unavailable');
    return readHeldChatHistory(db, result.target, request);
  })();
}

export function readAskThreadEmailHistory(db: Db, request: AskThreadEmailHistoryRequest) {
  return db.transaction(() => {
    const result = resolveAskThreadTarget(db, request);
    requireSource(result.kind === 'thread', 'ask-thread-unavailable');
    return readHeldEmailHistory(db, result.target, request);
  })();
}
import type { AskThreadInspectionRequest } from '../../shared/web/askThreadReader';
import { inspectContent } from '../source/sourceInspection';

export function inspectAskThreadContent(db: Db, request: AskThreadInspectionRequest) {
  return db.transaction(() => {
    const result = resolveAskThreadTarget(db, request);
    return result.kind === 'thread' || result.kind === 'content' ? inspectContent(db, result.target.recordId) : null;
  })();
}
