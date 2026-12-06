import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import type { SourcePayload } from '../../source/contract';
import type { SourceEntry } from '../../shared/web/types';
import {
  createChatWithFirstTurn,
  insertAssistantMessage,
  insertToolCall,
  finishToolCall,
  getChat,
  getChatSourceOnHeadBranch,
  setChatHead,
} from './chats';
import {
  resolveAskThreadTarget,
  readAskThreadChatHistory,
  readAskThreadEmailHistory,
  inspectAskThreadContent,
} from './askThreadReader';
import { resolveInboxConversationTarget } from '../inbox/inboxConversations';
import { acceptRecordDeletion, previewRecordDeletion } from '../source/sourceRecordPurge';
import { retainSourceDeletion, markAccessLost } from '../source/sourceLifecycle';
import { captureSourceVersion } from '../source/sourceVersions';
import { RETRIEVAL_REPOSITORIES } from '../source/sourceRetrieval';

const OUTLOOK_ARCHIVE = { id: 'f-archive', role: 'archive' as const, name: 'Archive', held: true };
const OUTLOOK_JUNK = { id: 'f-junk', role: 'junkemail' as const, name: 'Junk Email', held: false };

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

function saved(record: ReturnType<typeof seedRecord>, overrides: Partial<SourceEntry> = {}) {
  const { chatId, userMessageId } = createChatWithFirstTurn(db, { question: 'Which message?' }, 100);
  const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId: userMessageId }, 101);
  const toolCallId = insertToolCall(db, { messageId: assistantMessageId, seq: 0, name: 'search', arguments: {} }, 102);
  const entry: SourceEntry = {
    contentId: record.id,
    source: record.kind,
    sentRevision: record.revision,
    reference: {
      kind: 'source',
      source: record.kind,
      accountId: record.account_id,
      recordId: record.id,
    },
    context: 'work',
    timestamp: 100,
    title: 'Saved title',
    threadId: null,
    bodyStatus: 'ok',
    deepLink: null,
    participants: [],
    metadataLines: [],
    topics: [],
    bodyMd: 'Frozen evidence',
    ...overrides,
  };
  finishToolCall(db, { toolCallId, ok: true, resultText: '{}', sent: [{ entry, sentAs: 'snippet' }] }, 103);
  const item = getChat(db, chatId)!.items[0]!;
  return { selection: { chatId, itemId: item.id, headMessageId: assistantMessageId }, item, userMessageId };
}

describe('Ask held thread targets', () => {
  it.each(['gmail', 'apple-notes', 'apple-contacts', 'google-contacts'] as const)(
    'shows retained Deleted at source %s through the same Content lifecycle rule',
    (source) => {
      const record = seedRecord(db, source, 'retained-detail');
      const { selection } = saved(record);
      db.transaction(() => {
        captureSourceVersion(db, record, RETRIEVAL_REPOSITORIES[source].readStored(db, record)!, 150);
        db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(record.id);
        retainSourceDeletion(db, record, { reason: 'controlled-proof', observedAt: 200, sourceDeletedAt: 200 });
      })();
      const resolved = resolveAskThreadTarget(db, selection);
      expect(resolved.kind).not.toBe('unavailable');
      if (source === 'apple-contacts' || source === 'google-contacts') {
        expect(resolved).toMatchObject({
          kind: 'content',
          target: { sourceStatus: { state: 'deleted-at-source' }, card: { source, detail: { id: record.id } } },
        });
      } else {
        expect(inspectAskThreadContent(db, { ...selection, recordId: record.id })).toMatchObject({
          id: record.id,
          sourceStatus: { state: 'deleted-at-source' },
        });
      }
    },
  );
  it('opens retained Access lost Drive details without restoring them to model evidence', () => {
    const record = seedRecord(db, 'google-drive', 'lost-detail');
    const { selection } = saved(record);
    db.transaction(() => {
      captureSourceVersion(db, record, RETRIEVAL_REPOSITORIES['google-drive'].readStored(db, record)!, 150);
      db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(record.id);
      markAccessLost(db, record, { reason: 'controlled-proof', observedAt: 200, sourceDeletedAt: 200 });
    })();
    expect(resolveAskThreadTarget(db, selection)).toMatchObject({ kind: 'content' });
    expect(inspectAskThreadContent(db, { ...selection, recordId: record.id })).toMatchObject({
      sourceStatus: { state: 'access-lost' },
    });
  });
  it('opens a current Slack profile with the shared card presentation rather than a message history', () => {
    const record = seedRecord(db, 'slack', 'profile-card', {
      edit(p) {
        Object.assign(p, {
          type: 'profile',
          nativeKey: 'profile:U2',
          userId: 'U2',
          teamId: 'T',
          handle: 'ada',
          realName: 'Ada Current',
          displayName: 'Ada Current',
          jobTitle: 'Engineer',
          email: 'ada@example.test',
          phone: null,
          bot: false,
          deactivated: false,
          external: false,
          self: false,
        });
      },
    });
    const selection = saved(record, { metadataLines: ['Slack profile: Old name'] }).selection;
    expect(resolveAskThreadTarget(db, selection)).toMatchObject({
      kind: 'content',
      target: { card: { source: 'slack', detail: { id: record.id, displayName: 'Ada Current' } } },
    });
    expect(() => readAskThreadChatHistory(db, { ...selection, limit: 25 })).toThrow('ask-thread-unavailable');
  });
  it.each(['apple-notes', 'google-calendar', 'apple-contacts', 'obsidian'] as const)(
    'opens current %s details while keeping the exact evidence separate',
    (source) => {
      const record = seedRecord(db, source, 'current-detail');
      const { selection, item } = saved(record);
      expect(resolveAskThreadTarget(db, selection)).toMatchObject({
        kind: 'content',
        target: { recordId: record.id, source },
      });
      const detail = inspectAskThreadContent(db, { ...selection, recordId: record.id });
      if (source === 'apple-contacts') {
        expect(resolveAskThreadTarget(db, selection)).toMatchObject({
          target: { card: { detail: { id: record.id } } },
        });
      } else {
        expect(detail?.id).toBe(record.id);
        expect(detail?.source).toBe(source);
      }
      expect(getChat(db, selection.chatId)!.items[0]!.entry).toEqual(item.entry);
      const other = seedRecord(db, source, 'unrelated-detail');
      expect(inspectAskThreadContent(db, { ...selection, recordId: other.id })).toBeNull();
      // Use a head that does not authorize this evidence.
      expect(
        inspectAskThreadContent(db, { ...selection, headMessageId: 'foreign-head', recordId: record.id }),
      ).toBeNull();
    },
  );
  it.each(['gmail', 'apple-mail', 'outlook-mail'] as const)('opens archived %s without Inbox membership', (source) => {
    const record = seedRecord(db, source, 'archived', {
      ...(source === 'outlook-mail' ? { folder: OUTLOOK_ARCHIVE } : {}),
      edit(p) {
        if (p.source === 'gmail') {
          p.labels = ['SENT'];
          p.threadId = 'native-thread';
        }
        if (p.source === 'apple-mail') {
          p.mailboxKey = 'imap://account/Archive';
          p.threadId = 'native-thread';
        }
        if (p.source === 'outlook-mail') p.threadId = 'native-thread';
      },
    });
    const { selection, item } = saved(record);
    expect(resolveInboxConversationTarget(db, { scope: {}, recordId: record.id })).toBeNull();
    expect(resolveAskThreadTarget(db, selection)).toMatchObject({
      kind: 'thread',
      target: {
        recordId: record.id,
        conversation: { source, accountId: record.account_id },
        messageCount: 1,
      },
    });
    expect(getChatSourceOnHeadBranch(db, selection.chatId, item.id, selection.headMessageId)).toEqual(item);
  });

  it('keeps matching native IDs account scoped and rejects navigation outside the cited thread', () => {
    const edit = (p: SourcePayload) => {
      if (p.source === 'gmail') {
        p.labels = ['SENT'];
        p.threadId = 'same';
      }
    };
    const a = seedRecord(db, 'gmail', 'a', { accountKey: 'A', edit });
    const b = seedRecord(db, 'gmail', 'b', { accountKey: 'B', edit });
    const other = seedRecord(db, 'gmail', 'other', { accountKey: 'A' });
    const { selection } = saved(a);
    expect(resolveAskThreadTarget(db, selection)).toMatchObject({
      kind: 'thread',
      target: {
        conversation: { accountId: a.account_id },
        latestId: a.id,
        previousId: null,
        nextId: null,
      },
    });
    for (const recordId of [b.id, other.id])
      expect(resolveAskThreadTarget(db, { ...selection, recordId })).toMatchObject({ kind: 'unavailable' });
  });

  // Value: protects=UAT-K05-c, one native message ID held by two accounts never crosses accounts in a citation, its
  // saved copy or its thread target; fails_when=a lookup keys on the native ID alone; why_new=complete-uat-ws06-ask-sessions
  // task 1.5 (the existing test above uses different native IDs in a shared thread); seam=seedRecord accountKey
  it('same native message ID in two accounts: the saved copy and thread target stay with the cited account', () => {
    // Distinct test keys (the helper names records by key) carrying one identical native message ID.
    const edit = (p: SourcePayload) => {
      if (p.source === 'gmail') {
        p.nativeKey = 'same-native';
        p.messageId = 'same-native';
        p.labels = ['SENT'];
        p.threadId = 'same-thread';
      }
    };
    const a = seedRecord(db, 'gmail', 'in-a', { accountKey: 'A', edit });
    const b = seedRecord(db, 'gmail', 'in-b', { accountKey: 'B', edit });
    expect(a.native_key).toBe(b.native_key);
    expect(a.id).not.toBe(b.id);
    expect(a.account_id).not.toBe(b.account_id);
    const { selection, item } = saved(b);
    expect(item.contentId).toBe(b.id);
    expect(item.entry.reference).toMatchObject({ accountId: b.account_id, recordId: b.id });
    expect(getChatSourceOnHeadBranch(db, selection.chatId, item.id, selection.headMessageId)?.contentId).toBe(b.id);
    expect(resolveAskThreadTarget(db, selection)).toMatchObject({
      kind: 'thread',
      target: { recordId: b.id, conversation: { accountId: b.account_id }, messageCount: 1 },
    });
    expect(resolveAskThreadTarget(db, { ...selection, recordId: a.id })).toMatchObject({ kind: 'unavailable' });
  });

  it('rejects a source attached only on another branch and a stale head', () => {
    const { selection, userMessageId } = saved(seedRecord(db, 'gmail', 'branch'));
    setChatHead(db, selection.chatId, userMessageId);
    expect(getChatSourceOnHeadBranch(db, selection.chatId, selection.itemId, userMessageId)).toBeNull();
    expect(resolveAskThreadTarget(db, selection)).toEqual({ kind: 'unavailable', reason: 'selection-unavailable' });
  });

  it.each(['slack', 'imessage', 'whatsapp'] as const)('opens outgoing non-Inbox %s messages', (source) => {
    const record = seedRecord(db, source, 'outgoing', {
      edit(p) {
        if (p.source === 'imessage' || p.source === 'whatsapp' || (p.source === 'slack' && p.type === 'message'))
          p.direction = 'outgoing';
      },
    });
    expect(resolveInboxConversationTarget(db, { scope: {}, recordId: record.id })).toBeNull();
    expect(resolveAskThreadTarget(db, saved(record).selection)).toMatchObject({
      kind: 'thread',
      target: { recordId: record.id },
    });
  });

  it('uses the current Slack subtype rather than frozen metadata and excludes system events', () => {
    const record = seedRecord(db, 'slack', 'card');
    expect(
      resolveAskThreadTarget(db, saved(record, { metadataLines: ['Slack profile: Ana'] }).selection),
    ).toMatchObject({
      kind: 'thread',
    });
    const system = seedRecord(db, 'slack', 'system', {
      edit(p) {
        if (p.source === 'slack' && p.type === 'message') p.system = true;
      },
    });
    expect(resolveAskThreadTarget(db, saved(system).selection)).toMatchObject({ kind: 'unavailable' });
  });

  it('keeps identity-less mail singleton despite matching subjects', () => {
    const a = seedRecord(db, 'gmail', 'singleton', {
      edit(p) {
        if (p.source === 'gmail') p.threadId = null;
      },
    });
    seedRecord(db, 'gmail', 'unrelated', {
      edit(p) {
        if (p.source === 'gmail') p.threadId = null;
      },
    });
    expect(resolveAskThreadTarget(db, saved(a).selection)).toMatchObject({
      kind: 'thread',
      target: {
        conversation: { identity: { kind: 'record', id: a.id } },
        messageCount: 1,
      },
    });
  });

  it('distinguishes non-message copies, unavailable records and removed accounts', () => {
    expect(resolveAskThreadTarget(db, saved(seedRecord(db, 'apple-notes', 'note')).selection)).toMatchObject({
      kind: 'content',
    });
    const record = seedRecord(db, 'gmail', 'removed');
    const { selection } = saved(record);
    db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(record.id);
    expect(resolveAskThreadTarget(db, selection)).toEqual({ kind: 'unavailable', reason: 'record-unavailable' });
    // An account whose Delete was accepted: its evidence is Deleted from Brief, with no source-version fallback.
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(record.account_id);
    expect(resolveAskThreadTarget(db, selection)).toEqual({ kind: 'unavailable', reason: 'record-purged' });
  });

  it('reports a cited record Deleted from Brief as purged, never as a live or saved-copy destination (section 9)', () => {
    const record = seedRecord(db, 'gmail', 'purged-cite');
    const { selection } = saved(record);
    const preview = previewRecordDeletion(db, record.id)!;
    acceptRecordDeletion(db, preview, 200);
    expect(resolveAskThreadTarget(db, selection)).toEqual({ kind: 'unavailable', reason: 'record-purged' });
    const note = seedRecord(db, 'apple-notes', 'purged-note');
    const noteSelection = saved(note).selection;
    acceptRecordDeletion(db, previewRecordDeletion(db, note.id)!, 201);
    expect(resolveAskThreadTarget(db, noteSelection)).toEqual({ kind: 'unavailable', reason: 'record-purged' });
  });

  it('keeps retained and denied source history readable and frozen bytes unchanged', () => {
    const record = seedRecord(db, 'gmail', 'retained');
    const { selection, item } = saved(record);
    db.prepare("UPDATE source_connections SET phase='error',enabled=0 WHERE account_id=?").run(record.account_id);
    expect(resolveAskThreadTarget(db, selection)).toMatchObject({ kind: 'thread' });
    expect(getChat(db, selection.chatId)!.items[0]!.entry).toEqual(item.entry);
  });

  it.each(['gmail', 'apple-mail', 'outlook-mail'] as const)(
    'reads only bounded held %s headers and revalidates deletion',
    (source) => {
      const records = Array.from({ length: 60 }, (_, i) =>
        seedRecord(db, source, `archived-${i}`, {
          ...(source === 'outlook-mail' ? { folder: OUTLOOK_ARCHIVE } : {}),
          edit(p) {
            if (p.source === 'gmail' || p.source === 'apple-mail' || p.source === 'outlook-mail') {
              p.threadId = 'archived';
              p.timestamp = 100 + i;
            }
            if (p.source === 'gmail') p.labels = ['SENT'];
            if (p.source === 'apple-mail') p.mailboxKey = 'imap://account/Archive';
          },
        }),
      );
      const selected = records[30]!;
      const { selection } = saved(selected);
      const history = readAskThreadEmailHistory(db, { ...selection, limit: 25 });
      expect(history.rows).toHaveLength(25);
      expect(history.rows.map((r) => r.id)).toContain(selected.id);
      expect(history.rows.every((row) => !('bodyMd' in row))).toBe(true);
      expect(() => readAskThreadEmailHistory(db, { ...selection, limit: 51 })).toThrow();
      const other = seedRecord(db, source, 'other-thread');
      const otherSelection = saved(other).selection;
      expect(() =>
        readAskThreadEmailHistory(db, { ...otherSelection, limit: 25, cursor: history.olderCursor! }),
      ).toThrow();
      db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(selected.id);
      expect(() => readAskThreadEmailHistory(db, { ...selection, limit: 25 })).toThrow('ask-thread-unavailable');
    },
  );

  // Value: protects=Ask citation routing for Outlook Mail: a cited message outside the held folders (moved to Deleted Items) never opens, and its unheld neighbours never join the opened thread; fails_when=the Outlook arm skips the held guard; why_new=new source kind; seam=none
  it('never opens an unheld Outlook message and leaves unheld ones out of the thread', () => {
    const edit = (at: number) => (p: SourcePayload) => {
      if (p.source !== 'outlook-mail') return;
      p.threadId = 'conv';
      p.timestamp = at;
    };
    const kept = seedRecord(db, 'outlook-mail', 'kept', { folder: OUTLOOK_ARCHIVE, edit: edit(100) });
    const moved = seedRecord(db, 'outlook-mail', 'moved', { folder: OUTLOOK_ARCHIVE, edit: edit(200) });
    const junk = seedRecord(db, 'outlook-mail', 'junk', { folder: OUTLOOK_JUNK, edit: edit(300) });
    const keptCitation = saved(kept).selection;
    const movedCitation = saved(moved).selection;
    expect(resolveAskThreadTarget(db, keptCitation)).toMatchObject({
      kind: 'thread',
      target: { recordId: kept.id, messageCount: 2, latestId: moved.id, nextId: moved.id },
    });
    db.prepare('UPDATE outlook_mail_messages SET held=0 WHERE record_id=?').run(moved.id);
    expect(resolveAskThreadTarget(db, movedCitation)).toEqual({ kind: 'unavailable', reason: 'record-unavailable' });
    expect(resolveAskThreadTarget(db, saved(junk).selection)).toEqual({
      kind: 'unavailable',
      reason: 'record-unavailable',
    });
    expect(resolveAskThreadTarget(db, keptCitation)).toMatchObject({
      kind: 'thread',
      target: { recordId: kept.id, messageCount: 1, latestId: kept.id, nextId: null },
    });
    expect(resolveAskThreadTarget(db, { ...keptCitation, recordId: moved.id })).toMatchObject({ kind: 'unavailable' });
    expect(() => readAskThreadEmailHistory(db, { ...movedCitation, limit: 25 })).toThrow('ask-thread-unavailable');
    expect(readAskThreadEmailHistory(db, { ...keptCitation, limit: 25 }).rows.map((r) => r.id)).toEqual([kept.id]);
  });

  it('keeps singleton mail and native iMessage discussions and WhatsApp quotes', () => {
    const singleton = seedRecord(db, 'gmail', 'singleton-history', {
      edit(p) {
        if (p.source === 'gmail') p.threadId = null;
      },
    });
    expect(readAskThreadEmailHistory(db, { ...saved(singleton).selection, limit: 25 }).rows.map((r) => r.id)).toEqual([
      singleton.id,
    ]);
    const root = seedRecord(db, 'imessage', 'native-root');
    const reply = seedRecord(db, 'imessage', 'native-reply', {
      edit(p) {
        if (p.source === 'imessage') p.replyToGuid = root.native_key;
      },
    });
    const selection = saved(reply).selection;
    const history = readAskThreadChatHistory(db, { ...selection, limit: 25 });
    expect(history.discussion).toEqual({ parentId: root.native_key, originalId: root.id });
    expect(history.anchorId).toBe(root.id);
    expect(
      readAskThreadChatHistory(db, { ...selection, limit: 25, parentId: root.native_key }).history.messages.map(
        (m) => m.id,
      ),
    ).toEqual([reply.id]);
    expect(() => readAskThreadChatHistory(db, { ...selection, limit: 51 })).toThrow();
    const wa = seedRecord(db, 'whatsapp', 'native-quote', {
      edit(p) {
        if (p.source === 'whatsapp') p.quotedMessageId = 'unheld-original';
      },
    });
    const quotes = readAskThreadChatHistory(db, { ...saved(wa).selection, limit: 25 });
    expect(quotes.discussion).toBeNull();
    expect(quotes.history.messages.map((m) => m.id)).toContain(wa.id);
  });
});
