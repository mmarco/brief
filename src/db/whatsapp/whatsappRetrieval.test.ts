import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../index';
import { enableNomic, fakeEmbedder, fakeVec, indexAll, seedRecord, withVec } from '../rag/testing';
import { runRagSearch } from '../rag/search';
import { ragIndexing, rebuildRagIndex, stepRagIndex } from '../rag/indexer';
import { drainVecCleanup, ragCounts } from '../rag/embed';
import { setSourceEnabled } from '../source/sourceAccounts';
import { searchCurrentSources } from '../search';
import { stepContactProjection } from '../contacts/contactProjection';
import { inspectWhatsapp, listWhatsappContent, whatsappSummaries } from './whatsappInspection';
import { readSourceStatusFacts } from '../source/sourceStatusMetadata';
import { briefContext } from '../../mcp/tools/context';
import { listRecordsTool } from '../../mcp/tools/listRecords';
import { search } from '../../mcp/tools/search';
import { fakeRetrieval, toolDeps, getRecord } from '../../mcp/tools/testing';
import { createChatWithFirstTurn, finishToolCall, getChat, insertAssistantMessage, insertToolCall } from '../ask/chats';
import type { WhatsappDeletionReason } from '../../source/contract';

let db: Db, dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-wa-retrieval-'));
  db = withVec(open(join(dir, 'brief.db')));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});
const message = (key: string, revision = 1, reason?: WhatsappDeletionReason) =>
  seedRecord(db, 'whatsapp', key, {
    revision,
    edit: (p) => {
      if (p.source !== 'whatsapp') return;
      p.chat.name = 'Family lunch';
      p.body = reason ? '' : 'Family lunch on Sunday';
      p.preview = '';
      p.timestamp = key === 'deleted' ? 2000 : 1000;
      if (reason) {
        p.deleted = { at: 3000, reason };
        p.bodyStatus = 'source-empty';
      }
    },
  });
const engine = () => fakeRetrieval((r) => runRagSearch(db, r.query, r.k ?? 50, r.mode ?? 'hybrid', fakeVec(r.query)));

async function excluded(id: string, sibling: string): Promise<void> {
  for (const mode of ['lexical', 'semantic', 'hybrid'] as const) {
    const ids = runRagSearch(db, 'Family lunch', 50, mode, fakeVec('Family lunch')).hits.map((h) => h.recordId);
    expect(ids, mode).not.toContain(id);
    expect(ids, mode).toContain(sibling);
  }
  const deps = toolDeps(db, engine());
  expect((await getRecord(deps, { id })).ok).toBe(false);
  expect((await getRecord(deps, { id: sibling })).ok).toBe(true);
  for (const out of [await listRecordsTool(deps, {}), await search(deps, { query: 'Family lunch', k: 50 })]) {
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.sent.map((s) => s.entry.contentId)).not.toContain(id);
      expect(out.sent.map((s) => s.entry.contentId)).toContain(sibling);
    }
  }
  const context = await briefContext(deps);
  expect(context.ok && context.data.accounts).toEqual([
    expect.objectContaining({ records: 1, newest: '1969-12-31T19:00:01-05:00' }),
  ]);
  const person = await searchCurrentSources(db, '+14155552671', engine(), undefined, { region: 'US' });
  expect(person.contacts).toHaveLength(1);
  expect(person.sourceHits?.map((h) => h.recordId)).not.toContain(id);
  expect(person.sourceHits?.map((h) => h.recordId)).toContain(sibling);
}

it.each(['sender-deleted', 'deleted-for-me'] as const)(
  'excludes %s before cleanup, after indexing, rebuild and restart, preserving stored markers and snapshots',
  async (reason) => {
    await stepContactProjection(db, 'US');
    const deleted = message('deleted'),
      sibling = message('sibling');
    enableNomic(db);
    await indexAll(db, fakeEmbedder());
    await stepContactProjection(db, 'US');
    const before = await getRecord(toolDeps(db), { id: deleted.id });
    expect(before.ok).toBe(true);
    if (!before.ok) return;
    const chat = createChatWithFirstTurn(db, { question: 'lunch' }, 4000);
    const assistant = insertAssistantMessage(db, { parentMessageId: chat.userMessageId }, 4000);
    const call = insertToolCall(
      db,
      { messageId: assistant.assistantMessageId, seq: 0, name: 'get_record', arguments: { id: deleted.id } },
      4000,
    );
    finishToolCall(
      db,
      { toolCallId: call, ok: true, resultText: JSON.stringify(before.data), sent: before.sent },
      4000,
    );
    const frozen = getChat(db, chat.chatId)?.items[0]?.entry;
    db.prepare(
      "INSERT INTO contact_decisions VALUES('phone','+14155552671','phone','+14155552672','split',4000)",
    ).run();
    const decisions = db.prepare('SELECT * FROM contact_decisions').all();
    setSourceEnabled(db, deleted.account_id, false);
    message('deleted', 2, reason);
    await stepContactProjection(db, 'US');
    expect(db.prepare('SELECT count(*) n FROM rag_chunks WHERE record_id=?').get(deleted.id)).toEqual({ n: 1 });
    await excluded(deleted.id, sibling.id);
    // Simulate a pre-fix profile whose tombstone revision was fully indexed:
    // blank body, current revision, retained chat metadata and a stored vector.
    db.prepare('UPDATE rag_documents SET revision=2 WHERE record_id=?').run(deleted.id);
    db.prepare("UPDATE rag_chunks SET text='Family lunch' WHERE record_id=?").run(deleted.id);
    await excluded(deleted.id, sibling.id);
    // Coverage repair must clean an already-current legacy projection even with no queued work.
    db.prepare("DELETE FROM source_projection_work WHERE target_id='rag' AND record_id=?").run(deleted.id);
    await stepRagIndex(db);
    await indexAll(db, fakeEmbedder());
    drainVecCleanup(db);
    expect(ragIndexing(db)).toBe(false);
    expect(db.prepare('SELECT count(*) n FROM rag_documents WHERE record_id=?').get(deleted.id)).toEqual({ n: 0 });
    expect(db.prepare('SELECT count(*) n FROM rag_vec').get()).toEqual({ n: 1 });
    expect(ragCounts(db)[0]?.documents).toBe(1);
    await excluded(deleted.id, sibling.id);
    expect(inspectWhatsapp(db, deleted.id)).toMatchObject({
      deleted: { reason },
      bodyMd: null,
      preview: '',
      attachments: [],
    });
    expect(
      listWhatsappContent(db, { source: 'whatsapp', accountId: deleted.account_id, limit: 20 }).rows,
    ).toContainEqual(expect.objectContaining({ id: deleted.id, deleted: true, preview: '' }));
    expect(whatsappSummaries(db)[0]?.count).toBe(2);
    expect((await readSourceStatusFacts(db, async () => {}))[deleted.account_id]?.records).toBe(2);
    expect(getChat(db, chat.chatId)?.items[0]).toMatchObject({ entry: frozen, sourceRemoved: true });
    expect(db.prepare('SELECT * FROM contact_decisions').all()).toEqual(decisions);
    rebuildRagIndex(db);
    await indexAll(db, fakeEmbedder());
    drainVecCleanup(db);
    await excluded(deleted.id, sibling.id);
    db.close();
    db = withVec(open(join(dir, 'brief.db')));
    await stepRagIndex(db);
    await excluded(deleted.id, sibling.id);
    expect(getChat(db, chat.chatId)?.items[0]?.entry).toEqual(frozen);
    expect(db.prepare('SELECT count(*) n FROM source_records').get()).toEqual({ n: 2 });
  },
);

// This is the original metadata-match regression with indexing explicitly completed.
it.each(['sender-deleted', 'deleted-for-me'] as const)(
  'never indexes a fully committed %s tombstone as searchable chat metadata',
  async (reason) => {
    const deleted = message('deleted', 2, reason);
    await indexAll(db);
    expect(ragIndexing(db)).toBe(false);
    expect(runRagSearch(db, 'Family lunch', 50, 'lexical', null).hits.map((h) => h.recordId)).not.toContain(deleted.id);
  },
);

it("re-indexes a WhatsApp chat's earlier messages when its stored name changes, and only then", async () => {
  const record = seedRecord(db, 'whatsapp', 'renamed', {
    edit: (p) => {
      if (p.source !== 'whatsapp') return;
      p.chat.name = 'Neha Murthy';
      p.body = 'Bins go out on Tuesday';
      p.preview = '';
    },
  });
  await indexAll(db);
  const lexical = (q: string) => runRagSearch(db, q, 50, 'lexical', null).hits.map((h) => h.recordId);
  expect(lexical('Neha Murthy')).toContain(record.id);
  const chat = db.prepare('SELECT chat_jid FROM whatsapp_messages WHERE record_id=?').pluck().get(record.id);
  const state = () =>
    db.prepare('SELECT metadata_epoch,enumerated FROM rag_account_state WHERE account_id=?').get(record.account_id) as {
      metadata_epoch: number;
      enumerated: number;
    };
  const rename = (name: string) =>
    db.prepare('UPDATE whatsapp_chats SET name=? WHERE account_id=? AND chat_jid=?').run(name, record.account_id, chat);
  const before = state();
  rename('Neha Murthy');
  expect(state()).toEqual(before);
  rename('Artemas Residents');
  expect(state()).toEqual({ metadata_epoch: before.metadata_epoch + 1, enumerated: 0 });
  await indexAll(db);
  expect(lexical('Artemas Residents')).toContain(record.id);
  expect(lexical('Neha Murthy')).not.toContain(record.id);
  expect(db.prepare('SELECT thread_name FROM rag_documents WHERE record_id=?').pluck().get(record.id)).toBe(
    'Artemas Residents',
  );
});
