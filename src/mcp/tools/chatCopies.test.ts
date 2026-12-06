/**
 * Saved chat copies never enter live retrieval (ask-source-snapshots): a copy
 * is the user's record of what a model received, and D50 keeps it after its
 * source record is gone. Search, get_record and list_records read only source
 * tables, so neither the copy's text nor its deleted record comes back.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../../db/index';
import {
  createChatWithFirstTurn,
  finishToolCall,
  getChat,
  insertAssistantMessage,
  insertToolCall,
} from '../../db/ask/chats';
import { runRagSearch } from '../../db/rag/search';
import { indexAll, seedRecord } from '../../db/rag/testing';
import { getSourceConnection } from '../../db/source/sourceAccounts';
import { enqueueProjection } from '../../db/source/sourceProjection';
import { putSourceRecord } from '../../db/source/sourceRecords';
import type { SourceEntry } from '../../shared/web/types';
import { listRecordsTool } from './listRecords';
import { search } from './search';
import { fakeRetrieval, toolDeps, getRecord } from './testing';
import { allDayKey } from '../../shared/web/allDayDate';

const NOW = Date.parse('2026-09-22T12:00:00Z');
let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

function saveCopy(recordId: string, bodyMd: string): string {
  const { chatId, userMessageId } = createChatWithFirstTurn(db, { question: 'What did Ana say?' }, NOW);
  const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId: userMessageId }, NOW);
  const call = insertToolCall(
    db,
    { messageId: assistantMessageId, seq: 0, name: 'get_record', arguments: { id: recordId } },
    NOW,
  );
  const entry: SourceEntry = {
    contentId: recordId,
    source: 'gmail',
    reference: { kind: 'source', source: 'gmail', accountId: 'acct', recordId },
    sentRevision: 1,
    context: 'personal',
    timestamp: NOW,
    title: 'Copy',
    threadId: null,
    bodyStatus: 'ok',
    deepLink: null,
    participants: [],
    metadataLines: [],
    topics: [],
    bodyMd,
  };
  finishToolCall(db, { toolCallId: call, ok: true, resultText: '{}', sent: [{ entry, sentAs: 'whole' }] }, NOW);
  return chatId;
}

it('neither a saved copy nor its deleted record is returned by search, get_record or list_records', async () => {
  const record = seedRecord(db, 'gmail', 'ana', {
    edit: (p) => {
      p.title = 'Offsite';
      p.body = 'The quokkaplan is set for Friday.';
    },
  });
  await indexAll(db);
  const chatId = saveCopy(record.id, 'Frozen copy mentioning copyonlyword and the quokkaplan.');

  // While the record is live, only the live record matches, never the copy.
  expect(runRagSearch(db, 'copyonlyword', 50, 'lexical', null).hits).toEqual([]);
  expect(runRagSearch(db, 'quokkaplan', 50, 'lexical', null).hits.map((h) => h.recordId)).toEqual([record.id]);

  // The record is deleted at its source and the index catches up.
  putSourceRecord(db, { ...record, revision: 2, state: 'deleted' });
  enqueueProjection(
    db,
    { ...record, revision: 2, state: 'deleted' },
    getSourceConnection(db, record.account_id).generation,
  );
  await indexAll(db);

  for (const word of ['quokkaplan', 'copyonlyword'])
    expect(runRagSearch(db, word, 50, 'lexical', null).hits, word).toEqual([]);
  const deps = toolDeps(
    db,
    fakeRetrieval((request) => runRagSearch(db, request.query, request.k ?? 8, 'lexical', null)),
  );
  const found = await search(deps, { query: 'quokkaplan copyonlyword' });
  expect(found.ok && found.sent).toEqual([]);
  expect(await getRecord(deps, { id: record.id })).toEqual({ ok: false, error: expect.stringContaining('not found') });
  const listed = await listRecordsTool(deps, {});
  expect(listed.ok).toBe(true);
  // No record, snippet or sent entry carries the copy's text, under any id.
  expect(JSON.stringify(listed)).not.toContain('copyonlyword');
  expect(JSON.stringify(listed)).not.toContain('quokkaplan');
  expect(JSON.stringify(found)).not.toContain('copyonlyword');

  // The chat keeps its copy (D50).
  const chat = getChat(db, chatId)!;
  expect(chat.items.map((i) => i.entry.bodyMd)).toEqual(['Frozen copy mentioning copyonlyword and the quokkaplan.']);
});

it('saves an all-day copy with its flag, and reads an older copy without one as before', async () => {
  const holiday = seedRecord(db, 'apple-calendar', 'holiday', {
    edit: (p) => {
      if (p.source !== 'apple-calendar') return;
      Object.assign(p, {
        title: 'Founders day',
        allDay: true,
        floating: false,
        timestamp: allDayKey('2026-10-03'),
        start: { instant: null, date: '2026-10-03', timeZone: null },
        end: { instant: null, date: '2026-10-04', timeZone: null },
      });
    },
  });
  await indexAll(db);
  const deps = toolDeps(
    db,
    fakeRetrieval((request) => runRagSearch(db, request.query, request.k ?? 8, 'lexical', null)),
  );
  const read = await getRecord(deps, { id: holiday.id });
  if (!read.ok) throw Error('get_record failed');
  expect(read.sent[0]!.entry).toMatchObject({ allDay: true, timestamp: allDayKey('2026-10-03') });

  const { chatId, userMessageId } = createChatWithFirstTurn(db, { question: 'When is founders day?' }, NOW);
  const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId: userMessageId }, NOW);
  const call = insertToolCall(
    db,
    { messageId: assistantMessageId, seq: 0, name: 'get_record', arguments: { id: holiday.id } },
    NOW,
  );
  finishToolCall(db, { toolCallId: call, ok: true, resultText: '{}', sent: read.sent }, NOW);
  expect(getChat(db, chatId)!.items[0]!.entry).toMatchObject({ allDay: true, timestamp: allDayKey('2026-10-03') });

  const older = getChat(db, saveCopy('gmail:old', 'An older copy.'))!.items[0]!.entry;
  expect('allDay' in older).toBe(false);
  expect(older.timestamp).toBe(NOW);
});
