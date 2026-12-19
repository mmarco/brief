import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { claimPage, discoverFiles, savePage } from '../fileIndex/queue';
import { getRecords } from '../../mcp/tools/getRecord';
import { fakeRetrieval, toolDeps } from '../../mcp/tools/testing';
import { search } from '../../mcp/tools/search';
import { runRagSearch } from '../rag/search';
import {
  createChatWithFirstTurn,
  finishToolCall,
  getChat,
  getToolCall,
  insertAssistantMessage,
  insertToolCall,
} from './chats';
import { readAskFileCitation } from './fileEvidence';
import { listRecordsTool } from '../../mcp/tools/listRecords';
import { countRecordsTool } from '../../mcp/tools/counts';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
  db.prepare(
    "INSERT INTO knowledge_added_files VALUES('one','test.pdf','application/pdf',20,?,'dev','ino','ready',123,123)",
  ).run('b'.repeat(64));
  discoverFiles(db, [], {});
  const job = claimPage(db)!;
  savePage(db, job, {
    nativeText: 'Cover',
    ocr: '',
    description: '',
    model: 'fixture',
    status: 'ready',
    pageCount: 2,
    vector: null,
  });
  savePage(db, claimPage(db)!, {
    nativeText: 'Tuesday lagoon trip',
    ocr: '',
    description: '',
    model: 'fixture',
    status: 'ready',
    pageCount: 2,
    vector: null,
  });
});
afterEach(() => db.close());

it('reports file coverage only on request without changing record totals', async () => {
  const listed = await listRecordsTool(toolDeps(db), { files: true });
  expect(listed.ok && listed.data.fileCoverage).toMatchObject({ files: 1, pages: 2, ready: 2 });
  const counted = await countRecordsTool(toolDeps(db), { groupBy: 'source', files: true });
  expect(counted.ok && counted.data).toMatchObject({ total: 0, fileCoverage: { files: 1, pages: 2 } });
  const noFiles = await countRecordsTool(toolDeps(db), { groupBy: 'source' });
  expect(noFiles.ok && noFiles.data).not.toHaveProperty('fileCoverage');
});

it('rechecks the Ask scope before forwarding a worker file hit', async () => {
  const worker = fakeRetrieval(() => runRagSearch(db, 'lagoon', 8, 'lexical', null));
  const broad = await search(toolDeps(db, worker), { query: 'lagoon', people: false });
  expect(broad.ok && broad.data.files).toMatchObject([{ page: 2 }]);
  const scoped = await search(toolDeps(db, worker), { query: 'lagoon', people: false, sources: ['gmail'] });
  expect(scoped.ok && scoped.data.files).toEqual([]);
});

it('binds an interior page to the sent file revision and hides it after managed deletion', async () => {
  const file = db.prepare('SELECT id,revision FROM file_index_files').get() as { id: string; revision: string };
  const out = await getRecords(toolDeps(db), { file: { id: file.id, revision: file.revision, page: 2 } });
  expect(out.ok).toBe(true);
  if (!out.ok) return;
  const sent = out.files![0]!;
  const { chatId, userMessageId } = createChatWithFirstTurn(db, { question: 'What day is the trip?' });
  const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId: userMessageId });
  const call = insertToolCall(db, { messageId: assistantMessageId, seq: 0, name: 'get_record', arguments: {} });
  finishToolCall(db, {
    toolCallId: call,
    ok: true,
    resultText: JSON.stringify(out.data),
    sent: [],
    files: out.files ?? [],
  });
  expect(db.prepare('SELECT result_text FROM chat_tool_calls WHERE id=?').get(call)).toEqual({ result_text: null });
  expect(
    (db.prepare('SELECT text FROM ask_tool_result_manifests WHERE tool_call_id=?').all(call) as Array<{ text: string }>)
      .map((r) => r.text)
      .join(' '),
  ).not.toContain('Tuesday lagoon trip');
  expect(getToolCall(db, call)?.resultText).toContain('Tuesday lagoon trip');
  const files = getChat(db, chatId)?.files ?? [];
  expect(files).toHaveLength(1);
  expect(readAskFileCitation(db, chatId, assistantMessageId, files[0]!.citationId)?.page).toBe(2);
  expect(readAskFileCitation(db, chatId, assistantMessageId, files[0]!.citationId.replace(/:2$/, ':1'))).toBeNull();
  expect(sent.sentText).toContain('Tuesday lagoon trip');
  db.prepare('DELETE FROM knowledge_added_files WHERE id=?').run('one');
  expect(readAskFileCitation(db, chatId, assistantMessageId, files[0]!.citationId)).toBeNull();
  expect(getToolCall(db, call)?.resultText).not.toContain('Tuesday lagoon trip');
});

it('keeps the sent excerpt after a replacement without opening the new revision', async () => {
  const file = db.prepare('SELECT id,revision FROM file_index_files').get() as { id: string; revision: string };
  const out = await getRecords(toolDeps(db), { file: { id: file.id, revision: file.revision, page: 2 } });
  expect(out.ok).toBe(true);
  if (!out.ok) return;
  const { chatId, userMessageId } = createChatWithFirstTurn(db, { question: 'What day?' });
  const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId: userMessageId });
  const call = insertToolCall(db, { messageId: assistantMessageId, seq: 0, name: 'get_record', arguments: {} });
  finishToolCall(db, {
    toolCallId: call,
    ok: true,
    resultText: JSON.stringify(out.data),
    sent: [],
    files: out.files ?? [],
  });
  db.prepare("UPDATE knowledge_added_files SET digest=?,updated_at=updated_at+1 WHERE id='one'").run('c'.repeat(64));
  discoverFiles(db, [], {});
  const cited = readAskFileCitation(db, chatId, assistantMessageId, getChat(db, chatId)!.files![0]!.citationId);
  expect(cited?.live).toBe(false);
  expect(cited?.sentText).toContain('Tuesday lagoon trip');
  expect(getToolCall(db, call)?.resultText).toContain('Tuesday lagoon trip');
  expect((await getRecords(toolDeps(db), { file: { id: file.id, revision: file.revision, page: 2 } })).ok).toBe(false);
});
