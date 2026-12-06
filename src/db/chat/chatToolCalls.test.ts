import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import {
  contentIdsOnHeadBranch,
  createChatWithFirstTurn,
  finishAssistantMessage,
  finishToolCall,
  getChat,
  insertAssistantMessage,
  insertToolCall,
  regenerateAnswer,
  sweepInterruptedChats,
} from '../ask/chats';
import type { SourceEntry } from '../../shared/web/types';
import { seedRecord } from '../rag/testing';

const NOW = Date.parse('2026-09-22T12:00:00Z');
let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

const entry = (id: string, bodyMd: string, context: SourceEntry['context'] = 'personal'): SourceEntry => ({
  contentId: id,
  source: 'gmail',
  reference: { kind: 'source', source: 'gmail', accountId: 'acct', recordId: id },
  sentRevision: 2,
  context,
  timestamp: NOW - 1000,
  title: `Title ${id}`,
  threadId: null,
  bodyStatus: 'ok',
  deepLink: null,
  participants: [],
  metadataLines: [],
  topics: [],
  bodyMd,
});

function answering(): { chatId: string; userId: string; answerId: string } {
  const { chatId, userMessageId } = createChatWithFirstTurn(db, { question: 'What did Ana say?' }, NOW);
  const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId: userMessageId }, NOW);
  return { chatId, userId: userMessageId, answerId: assistantMessageId };
}

describe('chat tool calls', () => {
  it('records calls in order and freezes each sent record once, upgrading a snippet to the whole text', () => {
    const { chatId, answerId } = answering();
    const search = insertToolCall(
      db,
      { messageId: answerId, seq: 0, name: 'search', arguments: { query: 'Ana' } },
      NOW,
    );
    finishToolCall(
      db,
      {
        toolCallId: search,
        ok: true,
        resultText: '{"records":[...]}',
        sent: [
          { entry: entry('m1', 'snippet one'), sentAs: 'snippet' },
          { entry: entry('m2', 'snippet two', 'work'), sentAs: 'snippet' },
        ],
      },
      NOW + 1,
    );
    const read = insertToolCall(
      db,
      { messageId: answerId, seq: 1, name: 'get_record', arguments: { id: 'm1' } },
      NOW + 2,
    );
    finishToolCall(
      db,
      {
        toolCallId: read,
        ok: true,
        resultText: '{"text":"the whole body"}',
        sent: [{ entry: entry('m1', 'the whole body'), sentAs: 'whole' }],
      },
      NOW + 3,
    );
    // A later snippet never downgrades the whole copy.
    const again = insertToolCall(
      db,
      { messageId: answerId, seq: 2, name: 'search', arguments: { query: 'Ana again' } },
      NOW + 4,
    );
    finishToolCall(
      db,
      {
        toolCallId: again,
        ok: true,
        resultText: '{}',
        sent: [{ entry: entry('m1', 'snippet one'), sentAs: 'snippet' }],
      },
      NOW + 5,
    );

    const view = getChat(db, chatId)!;
    expect(view.toolCalls.map((t) => [t.seq, t.name, t.status, t.arguments, t.recordIds])).toEqual([
      [0, 'search', 'ok', { query: 'Ana' }, ['m1', 'm2']],
      [1, 'get_record', 'ok', { id: 'm1' }, ['m1']],
      [2, 'search', 'ok', { query: 'Ana again' }, ['m1']],
    ]);
    expect(view.toolCalls[1]!.resultText).toBe('{"text":"the whole body"}');
    const copies = view.items.map((i) => [i.contentId, i.messageId, i.sentAs, i.entry.bodyMd, i.toolCallId]);
    expect(copies).toEqual([
      ['m1', answerId, 'whole', 'the whole body', read],
      ['m2', answerId, 'snippet', 'snippet two', search],
    ]);
    expect(view.items[0]!.entry.reference).toEqual({
      kind: 'source',
      source: 'gmail',
      accountId: 'acct',
      recordId: 'm1',
    });
    // Tool copies count toward the citations a head-branch answer may keep.
    expect(contentIdsOnHeadBranch(db, chatId)).toEqual(['m1', 'm2']);
  });

  it('freezes where a live record lives on its copy, and nothing for a record it cannot read (search-ask-together)', () => {
    // The copy's sent revision (2, from entry()) is the record's current one.
    const note = seedRecord(db, 'gmail', 'n1', { accountKey: 'person-7@example.invalid', revision: 2 });
    const { chatId, answerId } = answering();
    const t = insertToolCall(db, { messageId: answerId, seq: 0, name: 'search', arguments: { query: 'x' } }, NOW);
    const live: SourceEntry = {
      ...entry(note.id, 'snip'),
      reference: { kind: 'source', source: 'gmail', accountId: note.account_id, recordId: note.id },
    };
    finishToolCall(
      db,
      {
        toolCallId: t,
        ok: true,
        resultText: '{"records":[]}',
        sent: [
          { entry: live, sentAs: 'snippet' },
          { entry: entry('gone', 'snip'), sentAs: 'snippet' },
        ],
      },
      NOW,
    );
    const view = getChat(db, chatId)!;
    expect(view.toolCalls[0]!.resultText).toBe('{"records":[]}');
    expect(view.items.find((i) => i.contentId === note.id)!.entry.place).toMatchObject({
      sender: null,
      where: { kind: 'label', label: 'person-7@example.invalid' },
    });
    expect(view.items.find((i) => i.contentId === 'gone')!.entry.place).toBeUndefined();
    // A malformed stored place reads as none (it is stored with the source-owned representation).
    db.prepare(
      `UPDATE source_evidence_representations SET metadata_json=json_set(metadata_json,'$.place',json('{"where":7}'))
       WHERE id IN (SELECT representation_id FROM ask_source_version_refs WHERE record_id=? AND context_item_id IS NOT NULL)`,
    ).run(note.id);
    expect(getChat(db, chatId)!.items.find((i) => i.contentId === note.id)!.entry.place).toBeUndefined();
  });

  it('keeps one copy when one result lists a record as a snippet and whole', () => {
    const { chatId, answerId } = answering();
    const t = insertToolCall(db, { messageId: answerId, seq: 0, name: 'x', arguments: {} }, NOW);
    finishToolCall(
      db,
      {
        toolCallId: t,
        ok: true,
        resultText: '',
        sent: [
          { entry: entry('m1', 'snip'), sentAs: 'snippet' },
          { entry: entry('m1', 'whole'), sentAs: 'whole' },
        ],
      },
      NOW,
    );
    expect(getChat(db, chatId)!.items.map((i) => [i.sentAs, i.entry.bodyMd])).toEqual([['whole', 'whole']]);
  });

  it('records an error result without copies', () => {
    const { chatId, answerId } = answering();
    const t = insertToolCall(db, { messageId: answerId, seq: 0, name: 'get_record', arguments: { id: 'x' } }, NOW);
    finishToolCall(db, { toolCallId: t, ok: false, resultText: 'Record not found', sent: [] }, NOW);
    expect(getChat(db, chatId)!.toolCalls[0]).toMatchObject({
      status: 'error',
      error: 'Record not found',
      resultText: 'Record not found',
      recordIds: [],
    });
    expect(getChat(db, chatId)!.items).toEqual([]);
  });

  it('gives a regenerated answer its own calls and copies, and leaves the abandoned answer its own', () => {
    const { chatId, userId, answerId } = answering();
    const t = insertToolCall(db, { messageId: answerId, seq: 0, name: 'get_record', arguments: {} }, NOW);
    finishToolCall(
      db,
      { toolCallId: t, ok: true, resultText: 'a', sent: [{ entry: entry('m1', 'first'), sentAs: 'whole' }] },
      NOW,
    );
    finishAssistantMessage(db, { messageId: answerId, content: 'first answer', status: 'complete' }, NOW);
    const { assistantMessageId: second } = regenerateAnswer(db, { userMessageId: userId }, NOW + 10);
    const t2 = insertToolCall(db, { messageId: second, seq: 0, name: 'search', arguments: {} }, NOW + 11);
    finishToolCall(
      db,
      { toolCallId: t2, ok: true, resultText: 'b', sent: [{ entry: entry('m9', 'other'), sentAs: 'snippet' }] },
      NOW + 12,
    );
    const view = getChat(db, chatId)!;
    expect(view.toolCalls.map((c) => c.id)).toEqual([t2]);
    expect(view.items.map((i) => i.contentId)).toEqual(['m9']);
    expect(db.prepare('SELECT count(*) n FROM chat_context_items WHERE message_id=?').get(answerId)).toEqual({ n: 1 });
  });

  it('cancels calls still running when the answer ends or the app restarts', () => {
    const { chatId, answerId } = answering();
    insertToolCall(db, { messageId: answerId, seq: 0, name: 'search', arguments: {} }, NOW);
    finishAssistantMessage(db, { messageId: answerId, content: '', status: 'cancelled' }, NOW + 1);
    expect(getChat(db, chatId)!.toolCalls[0]).toMatchObject({ status: 'cancelled', finishedAt: NOW + 1 });

    const other = answering();
    insertToolCall(db, { messageId: other.answerId, seq: 0, name: 'search', arguments: {} }, NOW);
    expect(sweepInterruptedChats(db, NOW + 2)).toBe(1);
    expect(getChat(db, other.chatId)!.toolCalls[0]!.status).toBe('cancelled');
  });
});

describe('siblingBranchHead', () => {
  it('moves to the previous or next sibling and lands on the newest end of that branch', async () => {
    const { siblingBranchHead, appendUserTurn } = await import('../ask/chats');
    const { chatId, userId, answerId: a1 } = answering();
    finishAssistantMessage(db, { messageId: a1, content: 'one', status: 'complete' }, NOW);
    const { userMessageId: u2 } = appendUserTurn(db, { chatId, parentMessageId: a1, question: 'follow-up' }, NOW + 1);
    const { assistantMessageId: a2 } = insertAssistantMessage(db, { parentMessageId: u2 }, NOW + 2);
    const { assistantMessageId: a1b } = regenerateAnswer(db, { userMessageId: userId }, NOW + 3);
    expect(siblingBranchHead(db, a1b, -1)).toBe(a2);
    expect(siblingBranchHead(db, a1, 1)).toBe(a1b);
    expect(siblingBranchHead(db, a1, -1)).toBeNull();
    expect(siblingBranchHead(db, 'nope', 1)).toBeNull();
    expect(getChat(db, chatId)!.chat.headMessageId).toBe(a1b);
  });
});

describe('finishing a tool call while another connection writes (broaden-ask-tools)', () => {
  it('saves the copies even when a worker commits while the places are read', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const Database = (await import('better-sqlite3')).default;
    const dir = mkdtempSync(join(tmpdir(), 'brief-finish-tool-'));
    const fileDb = open(join(dir, 'brief.db'));
    const other = new Database(join(dir, 'brief.db'));
    try {
      const record = seedRecord(fileDb, 'gmail', 'ana', {
        edit: (p) => {
          p.body = 'We picked Lisbon.';
        },
      });
      const { chatId, userMessageId } = createChatWithFirstTurn(fileDb, { question: 'Where?' }, NOW);
      const { assistantMessageId } = insertAssistantMessage(fileDb, { parentMessageId: userMessageId }, NOW);
      const call = insertToolCall(
        fileDb,
        { messageId: assistantMessageId, seq: 0, name: 'get_record', arguments: { ids: [record.id] } },
        NOW,
      );
      // While the record's place is read, a worker commits a write (the index replay does, constantly).
      const prepare = fileDb.prepare.bind(fileDb);
      let interleaved = false;
      (fileDb as unknown as { prepare: typeof prepare }).prepare = ((sql: string) => {
        const statement = prepare(sql);
        if (sql !== 'SELECT * FROM source_records WHERE id=?') return statement;
        const get = statement.get.bind(statement);
        return Object.assign(Object.create(statement), {
          get: (...args: unknown[]) => {
            const row = get(...args);
            if (!interleaved) {
              other.prepare("UPDATE chats SET draft='x' WHERE id=?").run(chatId);
              interleaved = true;
            }
            return row;
          },
        });
      }) as typeof prepare;
      const sent = {
        ...entry(record.id, 'We picked Lisbon.'),
        reference: {
          kind: 'source' as const,
          source: 'gmail' as const,
          accountId: record.account_id,
          recordId: record.id,
        },
        sentRevision: record.revision,
      };
      expect(() =>
        finishToolCall(
          fileDb,
          { toolCallId: call, ok: true, resultText: '{}', sent: [{ entry: sent, sentAs: 'whole' }] },
          NOW,
        ),
      ).not.toThrow();
      delete (fileDb as unknown as { prepare?: unknown }).prepare;
      expect(interleaved).toBe(true);
      expect(getChat(fileDb, chatId)!.items.map((i) => i.contentId)).toEqual([record.id]);
    } finally {
      other.close();
      fileDb.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Value: protects=a saved copy never freezes a place for a revision the record has left; fails_when=the revision recheck under the lock is dropped; why_new=the race test checks only that the save succeeds; seam=none
  it('freezes no place when the record moved to another revision while the places were read', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const Database = (await import('better-sqlite3')).default;
    const dir = mkdtempSync(join(tmpdir(), 'brief-finish-place-'));
    const fileDb = open(join(dir, 'brief.db'));
    const other = new Database(join(dir, 'brief.db'));
    try {
      const record = seedRecord(fileDb, 'gmail', 'ana', {
        edit: (p) => {
          p.body = 'We picked Lisbon.';
        },
      });
      const { chatId, userMessageId } = createChatWithFirstTurn(fileDb, { question: 'Where?' }, NOW);
      const { assistantMessageId } = insertAssistantMessage(fileDb, { parentMessageId: userMessageId }, NOW);
      const sent = {
        ...entry(record.id, 'We picked Lisbon.'),
        reference: {
          kind: 'source' as const,
          source: 'gmail' as const,
          accountId: record.account_id,
          recordId: record.id,
        },
        sentRevision: record.revision,
      };
      // Control: an unchanged record keeps its place.
      const first = insertToolCall(
        fileDb,
        { messageId: assistantMessageId, seq: 0, name: 'get_record', arguments: { ids: [record.id] } },
        NOW,
      );
      finishToolCall(
        fileDb,
        { toolCallId: first, ok: true, resultText: '{}', sent: [{ entry: sent, sentAs: 'snippet' }] },
        NOW,
      );
      expect(getChat(fileDb, chatId)!.items[0]!.entry.place).toBeTruthy();
      // A worker revises the record right after its place is read (a fresh connection: stmt() caches per connection).
      const saver = open(join(dir, 'brief.db'));
      const prepare = saver.prepare.bind(saver);
      // Once, at the first read (the places' read, before the write lock): later reads of the record happen under
      // saver's own write lock (source-owned evidence resolves the sent version there), where a second writer waits.
      let revised = false;
      (saver as unknown as { prepare: typeof prepare }).prepare = ((sql: string) => {
        const statement = prepare(sql);
        if (sql !== 'SELECT * FROM source_records WHERE id=?') return statement;
        const get = statement.get.bind(statement);
        return Object.assign(Object.create(statement), {
          get: (...args: unknown[]) => {
            const row = get(...args);
            if (!revised) {
              revised = true;
              other
                .prepare('UPDATE source_records SET revision=revision+1 WHERE id=? AND revision=?')
                .run(record.id, record.revision);
            }
            return row;
          },
        });
      }) as typeof prepare;
      const second = insertToolCall(
        fileDb,
        { messageId: assistantMessageId, seq: 1, name: 'get_record', arguments: { ids: [record.id] } },
        NOW,
      );
      let bumped = false;
      try {
        finishToolCall(
          saver,
          { toolCallId: second, ok: true, resultText: '{}', sent: [{ entry: sent, sentAs: 'whole' }] },
          NOW,
        );
        bumped = true;
      } finally {
        saver.close();
      }
      expect(bumped).toBe(true);
      const item = getChat(fileDb, chatId)!.items[0]!;
      expect(item.sentAs).toBe('whole');
      expect(item.entry.place).toBeUndefined();
    } finally {
      other.close();
      fileDb.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
