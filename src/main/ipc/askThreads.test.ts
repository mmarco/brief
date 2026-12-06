import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { open, type Db } from '../../db/index';
import { seedRecord } from '../../db/rag/testing';
import {
  createChatWithFirstTurn,
  insertAssistantMessage,
  insertToolCall,
  finishToolCall,
  getChat,
  setChatHead,
} from '../../db/ask/chats';
import type { SourceEntry } from '../../shared/web/types';
import type { InspectionDetail } from '../../shared/web/sourceInspection';
import { createAskThreadsIpc } from './askThreads';
import { registered } from './testing/registered';
import { inProcessReader } from './testing/reader';
import { READ_PRIORITY, type ReadName, type ReaderPort } from '../workers/reader-protocol';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
function fixture(source: 'gmail' | 'outlook-mail' | 'apple-notes' | 'apple-contacts' = 'gmail') {
  const record = seedRecord(db, source, 'archive', {
    ...(source === 'outlook-mail'
      ? { folder: { id: 'f-archive', role: 'archive' as const, name: 'Archive', held: true } }
      : {}),
    edit(p) {
      if (p.source === 'gmail') {
        p.labels = ['SENT'];
        p.threadId = 'thread';
      }
      if (p.source === 'outlook-mail') p.threadId = 'thread';
    },
  });
  const { chatId, userMessageId } = createChatWithFirstTurn(db, { question: 'Which email?' }, 100);
  const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId: userMessageId }, 101);
  const toolCallId = insertToolCall(db, { messageId: assistantMessageId, seq: 0, name: 'search', arguments: {} }, 102);
  const entry: SourceEntry = {
    contentId: record.id,
    source,
    sentRevision: 1,
    reference: { kind: 'source', source, accountId: record.account_id, recordId: record.id },
    context: 'work',
    timestamp: 100,
    title: 'Saved',
    threadId: null,
    bodyStatus: 'ok',
    deepLink: null,
    participants: [],
    metadataLines: [],
    topics: [],
    bodyMd: 'Frozen',
  };
  finishToolCall(db, { toolCallId, ok: true, resultText: '{}', sent: [{ entry, sentAs: 'snippet' }] }, 103);
  return {
    record,
    userMessageId,
    request: {
      chatId,
      itemId: getChat(db, chatId)!.items[0]!.id,
      headMessageId: assistantMessageId,
      recordId: record.id,
    },
  };
}
function invoke(
  reader = inProcessReader(() => db),
  verifyFiles = vi.fn(async () => undefined),
  detail = (d: InspectionDetail): InspectionDetail => d,
) {
  return registered(createAskThreadsIpc({ db: () => db, reader: () => reader, verifyFiles, detail }));
}
it.each(['apple-notes', 'apple-contacts'] as const)(
  'fences a pending %s target when account Delete is accepted',
  async (source) => {
    const { request, record } = fixture(source);
    const base = inProcessReader(() => db);
    let release!: () => void;
    const barrier = new Promise<void>((done) => {
      release = done;
    });
    let answered!: () => void;
    const ready = new Promise<void>((done) => {
      answered = done;
    });
    const reader: ReaderPort = {
      read: async (name, ...args) => {
        const result = await base.read(name, ...args);
        answered();
        await barrier;
        return result;
      },
    };
    const pending = invoke(reader)<Promise<unknown>>('resolveAskThreadTarget', request);
    await ready;
    db.prepare("UPDATE source_connections SET phase='deleting',generation=generation+1 WHERE account_id=?").run(
      record.account_id,
    );
    release();
    await expect(pending).rejects.toThrow('ask-thread-changed');
  },
);
it('exposes validated page-priority reads for archived mail without provider access', async () => {
  const { request } = fixture(),
    reads: ReadName[] = [];
  const call = invoke(inProcessReader(() => db, reads));
  await expect(call('resolveAskThreadTarget', request)).resolves.toMatchObject({ kind: 'thread' });
  await expect(call('readAskThreadEmailHistory', { ...request, limit: 25 })).resolves.toMatchObject({ total: 1 });
  await expect(call('inspectAskThreadContent', request)).resolves.toMatchObject({
    id: request.recordId,
    source: 'gmail',
  });
  for (const name of reads) expect(READ_PRIORITY[name]).toBe('page');
  expect(() => call('readAskThreadEmailHistory', { ...request, limit: 51 })).toThrow();
  expect(() => call('inspectAskThreadContent', { ...request, path: '/foreign' })).toThrow();
  expect(() => call('resolveAskThreadTarget', { chatId: '' })).toThrow();
});
it('rejects foreign saved items and navigated records', async () => {
  const a = fixture(),
    b = fixture(),
    call = invoke();
  await expect(call('resolveAskThreadTarget', { ...a.request, itemId: b.request.itemId })).resolves.toMatchObject({
    kind: 'unavailable',
  });
  const foreign = seedRecord(db, 'gmail', 'foreign', { accountKey: 'other' });
  await expect(call('inspectAskThreadContent', { ...a.request, recordId: foreign.id })).resolves.toBeNull();
});
it('returns source-unavailable for a saved citation whose account no longer exists', async () => {
  const { request } = fixture();
  db.prepare("UPDATE chat_context_items SET source_account_id='absent-account' WHERE id=?").run(request.itemId);
  const call = invoke();
  await expect(call('resolveAskThreadTarget', request)).resolves.toEqual({
    kind: 'unavailable',
    reason: 'source-unavailable',
  });
  await expect(call('inspectAskThreadContent', request)).resolves.toBeNull();
});
it.each(['branch', 'account', 'record'] as const)(
  'fences %s changes while file verification is deferred',
  async (change) => {
    const { request, record, userMessageId } = fixture();
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const verifyFiles = vi.fn(() => barrier),
      call = invoke(
        inProcessReader(() => db),
        verifyFiles,
      );
    const pending = call<Promise<unknown>>('inspectAskThreadContent', request);
    await vi.waitFor(() => expect(verifyFiles).toHaveBeenCalledOnce());
    if (change === 'branch') setChatHead(db, request.chatId, userMessageId);
    else if (change === 'account')
      db.prepare("UPDATE source_connections SET phase='deleting',generation=generation+1 WHERE account_id=?").run(
        record.account_id,
      );
    else db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(record.id);
    release();
    await expect(pending).resolves.toBeNull();
  },
);
it('fences a branch switch while worker history is deferred', async () => {
  const { request, userMessageId } = fixture();
  const base = inProcessReader(() => db);
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reader: ReaderPort = {
    read: async (name, ...args) => {
      const result = await base.read(name, ...args);
      await barrier;
      return result;
    },
  };
  const pending = invoke(reader)<Promise<unknown>>('readAskThreadEmailHistory', { ...request, limit: 25 });
  await Promise.resolve();
  setChatHead(db, request.chatId, userMessageId);
  release();
  await expect(pending).rejects.toThrow('ask-thread-changed');
});
// Value: protects=Ask citation routing for Outlook Mail: an archived Outlook citation opens through the IPC, and a record change during a deferred history read is fenced like Gmail's; fails_when=the IPC fingerprint has no Outlook arm, so a changed record is answered from a stale read; why_new=new source kind; seam=in-process reader
it('opens archived Outlook mail and fences a record change while worker history is deferred', async () => {
  const { request, record } = fixture('outlook-mail');
  await expect(invoke()('resolveAskThreadTarget', request)).resolves.toMatchObject({
    kind: 'thread',
    target: { conversation: { source: 'outlook-mail' }, messageCount: 1 },
  });
  const base = inProcessReader(() => db);
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reader: ReaderPort = {
    read: async (name, ...args) => {
      const result = await base.read(name, ...args);
      await barrier;
      return result;
    },
  };
  const pending = invoke(reader)<Promise<unknown>>('readAskThreadEmailHistory', { ...request, limit: 25 });
  await Promise.resolve();
  db.prepare('UPDATE source_records SET revision=revision+1 WHERE id=?').run(record.id);
  release();
  await expect(pending).rejects.toThrow('ask-thread-changed');
});

// Value: protects=Outlook's held state is a live read (D142): a folder moved under Deleted Items or out of the held
// tree sets held=0 with no revision, and the citation must stop opening; fails_when=the resolver or the IPC fence
// relies on the record revision alone; why_new=R1 note on the 11.1 deferred minor; seam=in-process reader
it('an Outlook message whose folder stops being held, with no revision, no longer opens', async () => {
  const { request, record } = fixture('outlook-mail');
  const call = invoke();
  db.prepare('UPDATE outlook_mail_messages SET held=0 WHERE record_id=?').run(record.id);
  expect(db.prepare('SELECT revision FROM source_records WHERE id=?').pluck().get(record.id)).toBe(1);
  await expect(call('resolveAskThreadTarget', request)).resolves.toEqual({
    kind: 'unavailable',
    reason: 'record-unavailable',
  });
  await expect(call('inspectAskThreadContent', request)).resolves.toBeNull();
});
it('fences an Outlook folder leaving the held tree while worker history is deferred', async () => {
  const { request, record } = fixture('outlook-mail');
  const base = inProcessReader(() => db);
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reader: ReaderPort = {
    read: async (name, ...args) => {
      const result = await base.read(name, ...args);
      await barrier;
      return result;
    },
  };
  const pending = invoke(reader)<Promise<unknown>>('readAskThreadEmailHistory', { ...request, limit: 25 });
  await Promise.resolve();
  db.prepare('UPDATE outlook_mail_messages SET held=0 WHERE record_id=?').run(record.id);
  release();
  await expect(pending).rejects.toThrow('ask-thread-changed');
});
// Value: protects=the Ask thread pane shows what Content and Inbox show for the same record (the Outlook
// "Retained from a disconnected account" note); fails_when=the fresh detail skips main's per-source overlay;
// why_new=R2-M1; seam=the detail dependency compose.ts passes (SourceModule.contentDetail)
it("applies main's per-source detail overlay to the detail it returns", async () => {
  const { request } = fixture('outlook-mail');
  const overlay = vi.fn((d: InspectionDetail): InspectionDetail => ({ ...d, retained: true }) as InspectionDetail);
  await expect(invoke(undefined, undefined, overlay)('inspectAskThreadContent', request)).resolves.toMatchObject({
    id: request.recordId,
    retained: true,
  });
  expect(overlay).toHaveBeenCalled();
});

// Value: protects=add-emoji-reactions-and-picker D2 (the Ask live reader's chat history carries whether the user can
// react; a frozen Ask copy never does); fails_when=readAskThreadChatHistory returns a message detail that main's live
// message overlay did not see; seam=createAskThreadsIpc's `messageDetail` dependency
it("passes each message detail of the Ask live chat history through main's live message overlay", async () => {
  const { request, record } = fixture('whatsapp' as never);
  const canReact = { ok: false, reason: 'helper-unavailable' } as const;
  const messageDetail = vi.fn(<D extends object>(d: D): D => ({ ...d, canReact }));
  const reader = inProcessReader(() => db);
  const call = registered(
    createAskThreadsIpc({
      db: () => db,
      reader: () => reader,
      verifyFiles: vi.fn(async () => undefined),
      detail: (d) => d,
      messageDetail,
    }),
  );
  const result = await call<Promise<{ history: { messages: Array<{ id: string; detail: unknown }> } }>>(
    'readAskThreadChatHistory',
    { ...request, limit: 25 },
  );
  expect(result.history.messages.find((m) => m.id === record.id)?.detail).toMatchObject({ id: record.id, canReact });
  expect(messageDetail).toHaveBeenCalled();
});
