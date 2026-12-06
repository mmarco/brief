/**
 * Source-owned Ask evidence (retain-deleted-source-records, plan section 5; design Decision 4).
 *
 * What a tool sent the model is an exact representation owned by the record's retained source version, and a tool
 * result is an ordered manifest of exact non-source text and source-owned segments. Ask owns associations only:
 * no `body_snapshot`, source metadata JSON or `result_text` holds source text of its own. Delete from Brief (the
 * real purge owner) removes every representation and replay segment of the record in every chat and branch, while
 * generated questions and answers stay byte-for-byte.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRetentionFixture, type RetentionFixture } from '../../index/testing/retainedSourceFixture';
import { seedRecord } from '../rag/testing';
import { fixturePayload } from '../../index/testing/sourceFixture';
import {
  createChatWithFirstTurn,
  deleteChat,
  finishAssistantMessage,
  finishToolCall,
  getChat,
  getChatMessage,
  getToolCall,
  insertAssistantMessage,
  insertToolCall,
  regenerateAnswer,
  setChatHead,
} from './chats';
import {
  ACCESS_LOST_NOTE,
  areEvidenceEpochsCurrent,
  captureSourceEvidence,
  materializeAskEvidence,
  materializeToolResult,
} from './sourceEvidence';
import { listRecordsTool } from '../../mcp/tools/listRecords';
import { getRecords } from '../../mcp/tools/getRecord';
import { findPeopleTool, getContactTool } from '../../mcp/tools/people';
import { listThreadsTool } from '../../mcp/tools/threads';
import { publishImportedGroupSnapshot } from '../contacts/contactImportedGroups';
import { setIdentityHolders } from '../contacts/contactShares';
import { getSourceConnection } from '../source/sourceAccounts';
import { toolDeps } from '../../mcp/tools/testing';
import type { SentRecord, ToolOutcome } from '../../mcp/tools/types';
import { acceptRecordDeletion, previewRecordDeletion, runRecordPurgePages } from '../source/sourceRecordPurge';
import { getCurrentSourceVersion } from '../source/sourceVersions';
import type { SourcePayload } from '../../source/contract';

const NOW = Date.parse('2026-10-18T12:00:00Z');

let h: RetentionFixture;
beforeEach(() => {
  h = createRetentionFixture('gmail', { now: () => NOW });
});
afterEach(() => h.close());

/** Record `a`: every record-derived field carries a word found nowhere else. */
function deliverDistinct(key: string, body: string, title: string, party: string): void {
  const payload = {
    ...fixturePayload(key, 'gmail'),
    title,
    body,
    participants: [{ role: 'to' as const, kind: 'email' as const, value: party }],
  } as SourcePayload;
  h.send([{ type: 'upsert', payload }]);
}

function question(text: string): { chatId: string; userMessageId: string } {
  return createChatWithFirstTurn(h.db, { question: text }, NOW);
}

/** One finished tool call on `answerId`: the result text is exactly the MCP server's (JSON of the data). */
function runTool(answerId: string, seq: number, name: string, outcome: ToolOutcome): string {
  if (!outcome.ok) throw new Error(outcome.error);
  const call = insertToolCall(h.db, { messageId: answerId, seq, name, arguments: {} }, NOW);
  // Exactly what askRun passes: the result text, the sent records and the tools' record-derived value owners.
  finishToolCall(
    h.db,
    {
      toolCallId: call,
      ok: true,
      resultText: JSON.stringify(outcome.data),
      sent: outcome.sent,
      owners: outcome.owners ?? [],
    },
    NOW,
  );
  return call;
}

const snippetOf = (key: string) => listRecordsTool(toolDeps(h.db), { sources: ['gmail'] }).then((o) => only(o, key));
const wholeOf = (key: string) => getRecords(toolDeps(h.db), { ids: [h.recordId(key)] });

/** A listing narrowed to one record, as its own tool call would have sent it. */
function only(outcome: ToolOutcome, key: string): ToolOutcome {
  if (!outcome.ok) return outcome;
  const id = h.recordId(key);
  const records = (outcome.data['records'] as Array<{ id: string }>).filter((r) => r.id === id);
  return { ok: true, data: { records }, sent: outcome.sent.filter((s) => s.entry.contentId === id) };
}

/** Every text column of every table holding `word`: the independent-copy leak check. */
function tablesHolding(word: string): string[] {
  const out: string[] = [];
  const tables = h.db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all() as Array<{ name: string }>;
  for (const { name } of tables) {
    let columns: Array<{ name: string }>;
    try {
      columns = h.db.prepare(`SELECT name FROM pragma_table_info(?)`).all(name) as Array<{ name: string }>;
    } catch {
      continue;
    }
    for (const col of columns) {
      let hit: unknown;
      try {
        hit = h.db.prepare(`SELECT 1 FROM "${name}" WHERE CAST("${col.name}" AS TEXT) LIKE ? LIMIT 1`).get(`%${word}%`);
      } catch {
        continue;
      }
      if (hit) out.push(`${name}.${col.name}`);
    }
  }
  return out;
}

async function purge(key: string): Promise<void> {
  const ref = getCurrentSourceVersion(h.db, h.recordId(key));
  if (!ref) throw new Error(`no version for ${key}`);
  await h.purge(ref);
}

describe('source-owned Ask evidence', () => {
  beforeEach(async () => {
    deliverDistinct('a', 'original snippet quokkaword and the whole body of the plan', 'Zephyrtitle', 'zelda@zz.test');
    h.deliver('b', 'unrelated wombatword body');
    await h.drainProjection();
  });

  // complete-uat-ws05-search-drive D5 (REV-28): Access lost keeps the evidence for saved readers and citations, but
  // no later model request receives it, including a replay in the same chat.
  describe('Access lost', () => {
    const loseAccess = (key: string) =>
      h.db
        .prepare(
          "UPDATE source_record_lifecycle SET state='access-lost',epoch=epoch+1,deletion_reason='drive-access-lost' WHERE record_id=?",
        )
        .run(h.recordId(key));

    it('display keeps access-lost evidence; replay shows the Access lost marker', async () => {
      const { userMessageId } = question('What is the plan?');
      const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
      const call = runTool(assistantMessageId, 0, 'get_record', await wholeOf('a'));
      loseAccess('a');
      expect(materializeToolResult(h.db, call).text).toContain('quokkaword');
      const replay = materializeAskEvidence(h.db, [call]).results.get(call)!;
      expect(replay).not.toContain('quokkaword');
      expect(replay).toContain(ACCESS_LOST_NOTE);
    });

    // Review finding 2: saved copies, the Sources rail and citations say Access lost, not current.
    it('saved copy is labelled access-lost', async () => {
      const { userMessageId, chatId } = question('What is the plan?');
      const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
      runTool(assistantMessageId, 0, 'get_record', await wholeOf('a'));
      loseAccess('a');
      expect(getChat(h.db, chatId)!.items[0]).toMatchObject({ lifecycle: 'access-lost' });
      expect(getChat(h.db, chatId)!.items[0]!.entry.bodyMd).toContain('quokkaword');
    });

    it('replay withholds after mid-run transition', async () => {
      const { userMessageId } = question('What is the plan?');
      const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
      const call = runTool(assistantMessageId, 0, 'get_record', await wholeOf('a'));
      const before = materializeAskEvidence(h.db, [call]);
      expect(before.results.get(call)).toContain('quokkaword');
      loseAccess('a');
      // The run's dispatch fence sees the transition and rebuilds the transcript without the text.
      expect(areEvidenceEpochsCurrent(h.db, before.epochs)).toBe(false);
      expect(materializeAskEvidence(h.db, [call]).results.get(call)).not.toContain('quokkaword');
    });
  });

  it('keeps one copy upgraded from snippet to whole in one answer, with each call materializing what it sent', async () => {
    const { userMessageId, chatId } = question('What is the plan?');
    const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
    const callA = runTool(assistantMessageId, 0, 'list_records', await snippetOf('a'));
    const callB = runTool(assistantMessageId, 1, 'get_record', await wholeOf('a'));
    const id = h.recordId('a');

    expect(materializeToolResult(h.db, callA).text).toContain('original snippet');
    expect(materializeToolResult(h.db, callB).text).toContain('whole body of the plan');
    expect(materializeToolResult(h.db, callB)).toMatchObject({ recordIds: [id], purgedRecordIds: [] });
    const view = getChat(h.db, chatId)!;
    expect(view.items).toHaveLength(1);
    expect(view.items[0]).toMatchObject({ sentAs: 'whole', toolCallId: callB, lifecycle: 'current' });
    expect(view.items[0]!.entry).toMatchObject({ title: 'Zephyrtitle', bodyMd: expect.stringContaining('whole body') });
    expect(view.toolCalls.map((c) => c.resultText)).toEqual([
      materializeToolResult(h.db, callA).text,
      materializeToolResult(h.db, callB).text,
    ]);
    // Both calls are associated with the record's version; Ask holds no source text of its own.
    const refs = h.db
      .prepare('SELECT tool_call_id,version_id FROM ask_source_version_refs WHERE record_id=? ORDER BY tool_call_id')
      .all(id) as Array<{ tool_call_id: string; version_id: string }>;
    expect(new Set(refs.map((r) => r.tool_call_id))).toEqual(new Set([callA, callB]));
    expect(new Set(refs.map((r) => r.version_id))).toEqual(new Set([getCurrentSourceVersion(h.db, id)!.versionId]));
    for (const word of ['quokkaword', 'Zephyrtitle', 'zelda@zz.test'])
      expect(
        tablesHolding(word).filter((t) => t.startsWith('chat_')),
        word,
      ).toEqual([]);
  });

  it('keeps different representations on different branches without substituting a later one', async () => {
    const { userMessageId, chatId } = question('What is the plan?');
    const first = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW).assistantMessageId;
    runTool(first, 0, 'list_records', await snippetOf('a'));
    finishAssistantMessage(h.db, { messageId: first, content: 'Snippet answer.', status: 'complete' }, NOW);
    const second = regenerateAnswer(h.db, { userMessageId }, NOW + 1).assistantMessageId;
    runTool(second, 0, 'get_record', await wholeOf('a'));
    finishAssistantMessage(h.db, { messageId: second, content: 'Whole answer.', status: 'complete' }, NOW + 1);

    expect(getChat(h.db, chatId)!.items.map((i) => i.sentAs)).toEqual(['whole']);
    setChatHead(h.db, chatId, first);
    const snippet = getChat(h.db, chatId)!.items;
    expect(snippet.map((i) => i.sentAs)).toEqual(['snippet']);
    const version = getCurrentSourceVersion(h.db, h.recordId('a'))!.versionId;
    expect(
      h.db
        .prepare('SELECT count(DISTINCT sent_as) n FROM source_evidence_representations WHERE version_id=?')
        .get(version),
    ).toEqual({ n: 2 });
  });

  it('never rewrites sent evidence after a source edit or a Contact rename', async () => {
    const { userMessageId, chatId } = question('What is the plan?');
    const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
    const call = runTool(assistantMessageId, 0, 'get_record', await wholeOf('a'));
    const before = { text: materializeToolResult(h.db, call).text, item: getChat(h.db, chatId)!.items[0] };

    deliverDistinct('a', 'edited body capybaraword', 'Edited title', 'zelda@zz.test');
    await h.drainProjection();
    h.db.prepare('UPDATE contacts SET display_name=?').run('Renamed Person');

    expect(materializeToolResult(h.db, call).text).toBe(before.text);
    expect(getChat(h.db, chatId)!.items[0]).toEqual(before.item);
    expect(before.text).not.toContain('capybaraword');
  });

  it('gives record-derived title, participant and attachment text to the source version', async () => {
    const { userMessageId, chatId } = question('Any files?');
    const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
    const read = await wholeOf('a');
    if (!read.ok) throw new Error(read.error);
    const facts = {
      coverage: 'complete' as const,
      attachments: [
        {
          kind: 'document' as const,
          filename: 'zanzibarfile.pdf',
          mimeType: 'application/pdf',
          declaredSize: 9,
          availability: 'available' as const,
        },
      ],
    };
    const records = (read.data['records'] as Array<Record<string, unknown>>).map((r) => ({ ...r, attachments: facts }));
    const sent: SentRecord[] = read.sent.map((s) => ({ ...s, entry: { ...s.entry, attachmentFacts: facts } }));
    const call = runTool(assistantMessageId, 0, 'get_record', { ok: true, data: { records }, sent });
    expect(getChat(h.db, chatId)!.items[0]!.entry.attachmentFacts).toEqual(facts);
    expect(materializeToolResult(h.db, call).text).toContain('zanzibarfile.pdf');
    for (const word of ['zanzibarfile', 'Zephyrtitle', 'zelda@zz.test'])
      expect(
        tablesHolding(word).filter((t) => t.startsWith('chat_') || t.startsWith('ask_')),
        word,
      ).toEqual([]);

    await purge('a');
    for (const word of ['zanzibarfile', 'Zephyrtitle', 'zelda@zz.test', 'quokkaword'])
      expect(tablesHolding(word), word).toEqual([]);
    const item = getChat(h.db, chatId)!.items[0]!;
    expect(item.lifecycle).toBe('deleted-from-brief');
    expect(item.entry).toMatchObject({ title: null, bodyMd: '', participants: [], metadataLines: [], timestamp: null });
    expect(item.entry.attachmentFacts).toBeUndefined();
  });

  it('keeps exact evidence readable, labelled Deleted at source, after the source deletes the record', async () => {
    const { userMessageId, chatId } = question('What is the plan?');
    const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
    const call = runTool(assistantMessageId, 0, 'get_record', await wholeOf('a'));
    const text = materializeToolResult(h.db, call).text;
    h.send([{ type: 'delete', nativeKey: fixturePayload('a', 'gmail').nativeKey }]); // Gmail's own deletion evidence
    expect(materializeToolResult(h.db, call)).toMatchObject({ text, purgedRecordIds: [] });
    expect(getChat(h.db, chatId)!.items[0]).toMatchObject({
      lifecycle: 'deleted-at-source',
      entry: { title: 'Zephyrtitle', bodyMd: expect.stringContaining('quokkaword') },
    });
  });

  it('binds a record acquired before versions existed to a sent-evidence version, capturing nothing from storage', async () => {
    const id = h.recordId('b');
    h.db.prepare('DELETE FROM source_record_lifecycle WHERE record_id=?').run(id);
    h.db.prepare('DELETE FROM source_record_versions WHERE record_id=?').run(id);
    const revision = (h.db.prepare('SELECT revision FROM source_records WHERE id=?').get(id) as { revision: number })
      .revision;
    const { userMessageId, chatId } = question('Unrelated?');
    const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
    const read = await wholeOf('b');
    if (!read.ok) throw new Error(read.error);
    expect(read.sent[0]!.version).toBeNull();
    runTool(assistantMessageId, 0, 'get_record', read);
    expect(
      h.db
        .prepare('SELECT provenance,source_revision,value_json FROM source_record_versions WHERE record_id=?')
        .all(id),
    ).toEqual([{ provenance: 'sent-evidence', source_revision: revision, value_json: null }]);
    expect(getChat(h.db, chatId)!.items[0]!.entry.bodyMd).toContain('wombatword');
  });

  it('binds the version actually sent, before the retained version of a record later deleted at source', async () => {
    const read = await wholeOf('a');
    if (!read.ok) throw new Error(read.error);
    const sentVersion = getCurrentSourceVersion(h.db, h.recordId('a'))!;
    // No provenance hint: resolution must find the exact sent revision itself.
    const unhinted: ToolOutcome = { ...read, sent: read.sent.map((s) => ({ entry: s.entry, sentAs: s.sentAs })) };
    deliverDistinct('a', 'edited body capybaraword', 'Edited title', 'zelda@zz.test');
    h.send([{ type: 'delete', nativeKey: fixturePayload('a', 'gmail').nativeKey }]);
    expect(getCurrentSourceVersion(h.db, h.recordId('a'))!.versionId).not.toBe(sentVersion.versionId);
    const { userMessageId } = question('What is the plan?');
    const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
    const call = runTool(assistantMessageId, 0, 'get_record', unhinted);
    expect(h.db.prepare('SELECT version_id FROM ask_source_version_refs WHERE tool_call_id=?').all(call)).toEqual([
      { version_id: sentVersion.versionId },
    ]);
  });

  it('deleting a chat removes its associations only, never the source-owned evidence', async () => {
    const { userMessageId, chatId } = question('What is the plan?');
    const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
    runTool(assistantMessageId, 0, 'get_record', await wholeOf('a'));
    const count = (sql: string) => (h.db.prepare(sql).get() as { n: number }).n;
    const representations = count('SELECT count(*) n FROM source_evidence_representations');
    expect(representations).toBeGreaterThan(0);

    deleteChat(h.db, chatId);
    expect(count('SELECT count(*) n FROM ask_source_version_refs')).toBe(0);
    expect(count('SELECT count(*) n FROM ask_tool_result_manifests')).toBe(0);
    expect(count('SELECT count(*) n FROM source_evidence_representations')).toBe(representations);
    expect(h.versionCount(h.recordId('a'))).toBe(1);
  });

  it('purges the record from every branch and chat, keeping other calls and generated messages byte-for-byte', async () => {
    const one = question('What is the plan?');
    const a1 = insertAssistantMessage(h.db, { parentMessageId: one.userMessageId }, NOW).assistantMessageId;
    const callA = runTool(a1, 0, 'list_records', await snippetOf('a'));
    const callOther = runTool(a1, 1, 'list_records', await snippetOf('b'));
    finishAssistantMessage(h.db, { messageId: a1, content: 'Quoted answer text remains.', status: 'complete' }, NOW);
    const a2 = regenerateAnswer(h.db, { userMessageId: one.userMessageId }, NOW + 1).assistantMessageId;
    const callB = runTool(a2, 0, 'get_record', await wholeOf('a'));
    finishAssistantMessage(
      h.db,
      { messageId: a2, content: 'Another answer quoting quokkaword.', status: 'complete' },
      NOW + 1,
    );
    const two = question('And the plan again?');
    const b1 = insertAssistantMessage(h.db, { parentMessageId: two.userMessageId }, NOW).assistantMessageId;
    const callC = runTool(b1, 0, 'get_record', await wholeOf('a'));
    const otherBefore = materializeToolResult(h.db, callOther).text;
    const messagesBefore = [one.userMessageId, a1, a2, two.userMessageId, b1].map((id) => getChatMessage(h.db, id));
    const id = h.recordId('a');

    await purge('a');

    expect(materializeToolResult(h.db, callA).text).not.toContain('original snippet');
    for (const call of [callA, callB, callC]) {
      const result = materializeToolResult(h.db, call);
      expect(result.purgedRecordIds).toContain(id);
      expect(result.text).not.toMatch(/quokkaword|Zephyrtitle|zelda@zz\.test/);
      expect(() => JSON.parse(result.text)).not.toThrow();
      expect(getToolCall(h.db, call)).toMatchObject({ resultText: result.text, purgedRecordIds: [id] });
    }
    expect(materializeToolResult(h.db, callOther)).toMatchObject({ text: otherBefore, purgedRecordIds: [] });
    expect(otherBefore).toContain('wombatword');
    expect([one.userMessageId, a1, a2, two.userMessageId, b1].map((m) => getChatMessage(h.db, m))).toEqual(
      messagesBefore,
    );
    expect(getChatMessage(h.db, a1)!.content).toBe('Quoted answer text remains.');
    expect(getChat(h.db, two.chatId)!.items.map((i) => i.lifecycle)).toEqual(['deleted-from-brief']);
    setChatHead(h.db, one.chatId, a1);
    expect(getChat(h.db, one.chatId)!.items.map((i) => [i.contentId, i.lifecycle])).toEqual([
      [id, 'deleted-from-brief'],
      [h.recordId('b'), 'current'],
    ]);
    // Only the generated answer that quotes it still holds the word: never a source copy.
    expect(tablesHolding('quokkaword')).toEqual(['chat_messages.content']);
  });

  it('denies evidence from acceptance on, before any purge page runs', async () => {
    const { userMessageId, chatId } = question('What is the plan?');
    const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
    const call = runTool(assistantMessageId, 0, 'get_record', await wholeOf('a'));
    acceptRecordDeletion(h.db, previewRecordDeletion(h.db, h.recordId('a'))!, NOW);
    expect(materializeToolResult(h.db, call).text).not.toContain('quokkaword');
    expect(getChat(h.db, chatId)!.items[0]).toMatchObject({ lifecycle: 'deleted-from-brief', entry: { bodyMd: '' } });
  });

  it('a delayed tool completion after acceptance adds no evidence and reports it unavailable', async () => {
    const { userMessageId, chatId } = question('What is the plan?');
    const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
    const read = await wholeOf('a');
    const job = acceptRecordDeletion(h.db, previewRecordDeletion(h.db, h.recordId('a'))!, NOW);
    expect(runRecordPurgePages(h.db, job.id).status).toBe('complete');
    const call = runTool(assistantMessageId, 0, 'get_record', read);

    const result = materializeToolResult(h.db, call);
    expect(result.purgedRecordIds).toEqual([h.recordId('a')]);
    expect(result.text).not.toContain('quokkaword');
    expect(getChat(h.db, chatId)!.items[0]).toMatchObject({ lifecycle: 'deleted-from-brief', entry: { bodyMd: '' } });
    await h.drainProjection(); // Search documents are the retrieval owner's to withdraw.
    expect(tablesHolding('quokkaword')).toEqual([]);
  });

  it('refuses to capture evidence for a purged record', async () => {
    const { userMessageId } = question('What is the plan?');
    const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
    const call = insertToolCall(
      h.db,
      { messageId: assistantMessageId, seq: 0, name: 'get_record', arguments: {} },
      NOW,
    );
    const read = await wholeOf('a');
    if (!read.ok) throw new Error(read.error);
    const ref = getCurrentSourceVersion(h.db, h.recordId('a'))!;
    acceptRecordDeletion(h.db, previewRecordDeletion(h.db, ref.recordId)!, NOW);
    expect(() =>
      h.db.transaction(() =>
        captureSourceEvidence(h.db, {
          toolCallId: call,
          ref,
          sentAs: 'whole',
          sentText: read.sent[0]!.entry.bodyMd,
          sentMetadata: read.sent[0]!.entry,
        }),
      )(),
    ).toThrow(/record-purged/);
  });

  it('reads legacy saved copies through, but never a purged record’s legacy text', async () => {
    const { userMessageId, chatId } = question('Legacy?');
    const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
    const id = h.recordId('a');
    const call = insertToolCall(
      h.db,
      { messageId: assistantMessageId, seq: 0, name: 'get_record', arguments: {} },
      NOW,
    );
    // A row written before this change: Ask-owned copies of the text.
    h.db
      .prepare("UPDATE chat_tool_calls SET status='ok',result_text=?,record_ids_json=?,finished_at=? WHERE id=?")
      .run(JSON.stringify({ records: [{ id, text: 'legacy quokkaword copy' }] }), JSON.stringify([id]), NOW, call);
    h.db
      .prepare(
        `INSERT INTO chat_context_items(id,chat_id,message_id,content_id,source,context,title,content_timestamp,entry_json,body_snapshot,origin,attached_at,reference_kind,source_account_id,source_record_id,source_revision,tool_call_id,sent_as)
         VALUES('legacy',?,?,?,'gmail','work','Zephyrtitle',100,'{"bodyStatus":"ok"}','legacy quokkaword copy','retrieval',?,'source',?,?,1,?,'whole')`,
      )
      .run(chatId, assistantMessageId, id, NOW, h.accountId, id, call);
    expect(materializeToolResult(h.db, call).text).toContain('legacy quokkaword copy');
    expect(getChat(h.db, chatId)!.items[0]).toMatchObject({ lifecycle: 'current', entry: { title: 'Zephyrtitle' } });

    const job = acceptRecordDeletion(h.db, previewRecordDeletion(h.db, id)!, NOW);
    expect(materializeToolResult(h.db, call)).toMatchObject({ purgedRecordIds: [id] });
    expect(materializeToolResult(h.db, call).text).not.toContain('quokkaword');
    expect(getChat(h.db, chatId)!.items[0]).toMatchObject({ lifecycle: 'deleted-from-brief', entry: { title: null } });
    runRecordPurgePages(h.db, job.id);
    await h.drainProjection();
    expect(tablesHolding('quokkaword')).toEqual([]);
    expect(tablesHolding('Zephyrtitle')).toEqual([]);
  });
});

describe('tool results that cannot be separated by record', () => {
  it('keeps a result it cannot split whole while current, and redacts all of it once any record is purged', async () => {
    h.deliver('a', 'first wallabyword body');
    h.deliver('b', 'second numbatword body');
    await h.drainProjection();
    const { userMessageId } = question('Both?');
    const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
    const both = await getRecords(toolDeps(h.db), { ids: [h.recordId('a'), h.recordId('b')] });
    if (!both.ok) throw new Error(both.error);
    const call = insertToolCall(
      h.db,
      { messageId: assistantMessageId, seq: 0, name: 'get_record', arguments: {} },
      NOW,
    );
    // Not JSON of the data: nothing says which part belongs to which record.
    const text = `a: first wallabyword body; b: second numbatword body`;
    finishToolCall(h.db, { toolCallId: call, ok: true, resultText: text, sent: both.sent }, NOW);
    expect(materializeToolResult(h.db, call).text).toBe(text);
    expect(h.db.prepare('SELECT result_text FROM chat_tool_calls WHERE id=?').get(call)).toEqual({ result_text: null });

    // Purge the record that does NOT hold the stored whole result: its text still goes from every table.
    await purge('b');
    const result = materializeToolResult(h.db, call);
    expect(result.text).not.toMatch(/wallabyword|numbatword/);
    expect(result.purgedRecordIds).toEqual([h.recordId('b')]);
    expect(tablesHolding('numbatword')).toEqual([]);
    // The surviving record's own evidence is untouched: only its share of the unseparable result went.
    expect(tablesHolding('wallabyword').filter((t) => t.startsWith('chat_') || t.startsWith('ask_'))).toEqual([]);
  });

  it('a failed call that sent records is redacted the same way', async () => {
    h.deliver('a', 'first wallabyword body');
    h.deliver('b', 'second numbatword body');
    await h.drainProjection();
    const { userMessageId } = question('Both?');
    const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
    const both = await getRecords(toolDeps(h.db), { ids: [h.recordId('a'), h.recordId('b')] });
    if (!both.ok) throw new Error(both.error);
    const call = insertToolCall(
      h.db,
      { messageId: assistantMessageId, seq: 0, name: 'get_record', arguments: {} },
      NOW,
    );
    finishToolCall(
      h.db,
      { toolCallId: call, ok: false, resultText: 'failed after reading numbatword', sent: both.sent },
      NOW,
    );
    await purge('b');
    expect(materializeToolResult(h.db, call).text).not.toContain('numbatword');
    expect(tablesHolding('numbatword')).toEqual([]);
  });
});

describe('record-derived strings outside a record object', () => {
  it('list_threads: a thread name goes with the record it was derived from', async () => {
    h.send([
      {
        type: 'upsert',
        payload: { ...fixturePayload('a', 'gmail'), title: 'Thrushtitle plans', threadId: 'thr-1' } as SourcePayload,
      },
    ]);
    h.deliver('b', 'unrelated wombatword body');
    await h.drainProjection();
    const { userMessageId } = question('Which threads?');
    const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
    const outcome = await listThreadsTool(toolDeps(h.db), {});
    if (!outcome.ok) throw new Error(outcome.error);
    expect(JSON.stringify(outcome.data)).toContain('Thrushtitle plans');
    const call = runTool(assistantMessageId, 0, 'list_threads', outcome);
    expect(materializeToolResult(h.db, call).text).toBe(JSON.stringify(outcome.data));
    expect(tablesHolding('Thrushtitle').filter((t) => t.startsWith('chat_') || t.startsWith('ask_'))).toEqual([]);

    await purge('a');
    const after = materializeToolResult(h.db, call);
    expect(after.text).not.toContain('Thrushtitle');
    expect(after.purgedRecordIds).toEqual([h.recordId('a')]);
    expect(() => JSON.parse(after.text)).not.toThrow();
    expect(tablesHolding('Thrushtitle')).toEqual([]);
  });

  it('find_people: a name suggestion goes with the record it came from', async () => {
    h.send([
      {
        type: 'upsert',
        payload: {
          ...fixturePayload('a', 'gmail'),
          participants: [{ role: 'sender', kind: 'email', value: 'zorb@zz.test', name: 'Zorblax Quill' }],
        } as SourcePayload,
      },
    ]);
    await h.drainProjection();
    const { userMessageId } = question('Who sent that?');
    const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
    const outcome = await findPeopleTool(toolDeps(h.db), { query: 'zorb@zz.test' });
    if (!outcome.ok) throw new Error(outcome.error);
    expect(JSON.stringify(outcome.data)).toContain('Zorblax Quill');
    const call = runTool(assistantMessageId, 0, 'find_people', outcome);
    expect(materializeToolResult(h.db, call).text).toBe(JSON.stringify(outcome.data));
    expect(tablesHolding('Zorblax').filter((t) => t.startsWith('chat_') || t.startsWith('ask_'))).toEqual([]);

    await purge('a');
    const after = materializeToolResult(h.db, call);
    expect(after.text).not.toContain('Zorblax');
    expect(after.purgedRecordIds).toEqual([h.recordId('a')]);
    expect(tablesHolding('Zorblax')).toEqual([]);
  });
});

describe('Contact tools', () => {
  it('binds a card object to its source version and keeps the Contact-owned rest of the result', async () => {
    h.close();
    h = createRetentionFixture('apple-contacts', { now: () => NOW });
    h.deliver('a', 'card note okapiword');
    await h.drainProjection();
    const card = h.recordId('a');
    const contactId = (
      h.db.prepare('SELECT contact_id FROM contact_source_cards WHERE record_id=?').get(card) as { contact_id: string }
    ).contact_id;
    const { userMessageId } = question('Who is this?');
    const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
    const outcome = await getContactTool(toolDeps(h.db), { contactId });
    if (!outcome.ok) throw new Error(outcome.error);
    expect(outcome.sent.map((s) => s.entry.contentId)).toEqual([card]);
    const call = runTool(assistantMessageId, 0, 'get_contact', outcome);

    const segments = h.db
      .prepare('SELECT kind,record_id FROM ask_tool_result_manifests WHERE tool_call_id=? ORDER BY segment')
      .all(call) as Array<{ kind: string; record_id: string | null }>;
    expect(segments.filter((s) => s.kind === 'source').map((s) => s.record_id)).toEqual([card]);
    expect(materializeToolResult(h.db, call).text).toBe(JSON.stringify(outcome.data));

    await purge('a');
    const after = materializeToolResult(h.db, call);
    expect(after.purgedRecordIds).toEqual([card]);
    const data = JSON.parse(after.text) as { contactId: string; cards: Array<Record<string, unknown>> };
    expect(data.contactId).toBe(contactId);
    expect(data.cards).toEqual([expect.objectContaining({ id: card, deletedFromBrief: true })]);
    expect(Object.keys(data.cards[0]!)).not.toContain('fields');
  });

  it('a card-supplied Contact name and addresses go with the card', async () => {
    h.close();
    h = createRetentionFixture('apple-contacts', { now: () => NOW });
    const base = fixturePayload('a', 'apple-contacts') as SourcePayload & Record<string, unknown>;
    h.send([
      {
        type: 'upsert',
        payload: {
          ...base,
          title: 'Okapina Zuul',
          displayName: 'Okapina Zuul',
          identifiers: [{ label: 'work', value: 'okapina@zz.test', kind: 'email', normalizedValue: 'okapina@zz.test' }],
          fields: { ...(base['fields'] as object), givenName: 'Okapina', familyName: 'Zuul' },
        } as SourcePayload,
      },
    ]);
    await h.drainProjection();
    const card = h.recordId('a');
    const contactId = (
      h.db.prepare('SELECT contact_id FROM contact_source_cards WHERE record_id=?').get(card) as { contact_id: string }
    ).contact_id;
    const { userMessageId } = question('Who is this card?');
    const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
    const outcome = await getContactTool(toolDeps(h.db), { contactId });
    if (!outcome.ok) throw new Error(outcome.error);
    expect(outcome.data).toMatchObject({ name: 'Okapina Zuul', emails: ['okapina@zz.test'] });
    const call = runTool(assistantMessageId, 0, 'get_contact', outcome);
    expect(materializeToolResult(h.db, call).text).toBe(JSON.stringify(outcome.data));
    expect(tablesHolding('kapina').filter((t) => t.startsWith('chat_') || t.startsWith('ask_'))).toEqual([]);

    await purge('a');
    const after = materializeToolResult(h.db, call);
    expect(after.text).not.toMatch(/okapina/i);
    expect((JSON.parse(after.text) as { contactId: string }).contactId).toBe(contactId);
    expect(tablesHolding('kapina')).toEqual([]);
  });

  /** Apple Contacts cards with these names and addresses, delivered as the source sends them. */
  function cards(...specs: Array<{ key: string; name: string; email: string }>): void {
    h.close();
    h = createRetentionFixture('apple-contacts', { now: () => NOW });
    for (const spec of specs) {
      const base = fixturePayload(spec.key, 'apple-contacts') as SourcePayload & Record<string, unknown>;
      const [given, family] = spec.name.split(' ');
      h.send([
        {
          type: 'upsert',
          payload: {
            ...base,
            title: spec.name,
            displayName: spec.name,
            identifiers: [{ label: 'work', value: spec.email, kind: 'email', normalizedValue: spec.email }],
            fields: { ...(base['fields'] as object), givenName: given, familyName: family ?? '' },
          } as SourcePayload,
        },
      ]);
    }
  }
  const contactOf = (key: string): string =>
    (
      h.db.prepare('SELECT contact_id FROM contact_source_cards WHERE record_id=?').get(h.recordId(key)) as {
        contact_id: string;
      }
    ).contact_id;
  async function savedContact(contactId: string): Promise<{ call: string; data: Record<string, unknown> }> {
    const { userMessageId } = question('Who is this card?');
    const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
    const outcome = await getContactTool(toolDeps(h.db), { contactId });
    if (!outcome.ok) throw new Error(outcome.error);
    const call = runTool(assistantMessageId, 0, 'get_contact', outcome);
    expect(materializeToolResult(h.db, call).text).toBe(JSON.stringify(outcome.data));
    return { call, data: outcome.data };
  }
  const askTables = (word: string) =>
    tablesHolding(word).filter((t) => t.startsWith('chat_') || t.startsWith('ask_') || t.startsWith('source_evidence'));

  it('a shared address and another holder’s card name go with the cards that supply them', async () => {
    cards(
      { key: 'a', name: 'Okapina Zuul', email: 'sharedbox@zz.test' },
      { key: 'b', name: 'Bertramo Quist', email: 'bertramo@zz.test' },
    );
    await h.drainProjection();
    // The user says both people hold the address (Contacts' Identities page).
    setIdentityHolders(
      h.db,
      { kind: 'email', value: 'sharedbox@zz.test' },
      [contactOf('a'), contactOf('b')],
      'Home',
      NOW,
    );
    const saved = await savedContact(contactOf('a'));
    expect(saved.data['sharedIdentities']).toEqual([
      expect.objectContaining({
        value: 'sharedbox@zz.test',
        otherHolders: [expect.objectContaining({ name: 'Bertramo Quist' })],
      }),
    ]);
    // The other holder's card goes: its name leaves the saved result; the address card a still supplies stays.
    await purge('b');
    let text = materializeToolResult(h.db, saved.call).text;
    expect(text).not.toContain('Bertramo');
    expect(text).toContain('sharedbox@zz.test');
    expect(askTables('Bertramo')).toEqual([]);
    // Card a goes: its address leaves everywhere it was sent, sharedIdentities included.
    await purge('a');
    text = materializeToolResult(h.db, saved.call).text;
    expect(text).not.toMatch(/sharedbox|Okapina/);
    expect(askTables('sharedbox')).toEqual([]);
  });

  it('an imported Group name goes with the member card that supplies it', async () => {
    cards({ key: 'a', name: 'Okapina Zuul', email: 'okapina@zz.test' });
    const accountKey = (
      h.db.prepare('SELECT account_key FROM source_accounts WHERE id=?').get(h.accountId) as { account_key: string }
    ).account_key;
    expect(
      publishImportedGroupSnapshot(h.db, {
        source: 'apple-contacts',
        accountId: h.accountId,
        accountKey,
        generation: String(getSourceConnection(h.db, h.accountId).generation),
        complete: true,
        groups: [
          {
            nativeGroupId: 'club',
            name: 'Zebrafinch Club',
            isFavorite: false,
            membersComplete: true,
            memberTotal: 1,
            nativeMemberCardKeys: [fixturePayload('a', 'apple-contacts').nativeKey],
          },
        ],
      }),
    ).toBe(true);
    await h.drainProjection();
    const contactId = contactOf('a');
    const saved = await savedContact(contactId);
    expect(JSON.stringify(saved.data['groups'])).toContain('Zebrafinch Club');
    const { userMessageId } = question('Who is in it?');
    const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
    const found = await findPeopleTool(toolDeps(h.db), { query: 'okapina@zz.test' });
    if (!found.ok) throw new Error(found.error);
    expect(JSON.stringify(found.data)).toContain('Zebrafinch Club');
    const findCall = runTool(assistantMessageId, 0, 'find_people', found);

    await purge('a');
    for (const call of [saved.call, findCall]) {
      const text = materializeToolResult(h.db, call).text;
      expect(text).not.toMatch(/Zebrafinch|okapina/i);
      expect(() => JSON.parse(text)).not.toThrow();
    }
    expect(askTables('Zebrafinch')).toEqual([]);
  });

  it('a find_people match on a card address goes with the card', async () => {
    cards({ key: 'a', name: 'Okapina Zuul', email: 'okapina@zz.test' });
    await h.drainProjection();
    const { userMessageId } = question('Who matches?');
    const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
    const found = await findPeopleTool(toolDeps(h.db), { query: 'okapina@zz.test' });
    if (!found.ok) throw new Error(found.error);
    expect(JSON.stringify(found.data)).toContain('"matched":{"kind":"email","value":"okapina@zz.test"}');
    const call = runTool(assistantMessageId, 0, 'find_people', found);
    await purge('a');
    expect(materializeToolResult(h.db, call).text).not.toMatch(/okapina/i);
    expect(askTables('kapina')).toEqual([]);
  });
});

it('withholds an inseparable legacy calendar result on replay and preserves its saved text', () => {
  const { userMessageId } = question('Legacy calendar evidence');
  const { assistantMessageId } = insertAssistantMessage(h.db, { parentMessageId: userMessageId }, NOW);
  const event = seedRecord(h.db, 'google-calendar', 'legacy-future', {
    edit(p) {
      if (p.source !== 'google-calendar') throw Error('fixture');
      p.start = { instant: NOW + 86400000, date: null, timeZone: 'UTC' };
      p.end = { instant: NOW + 90000000, date: null, timeZone: 'UTC' };
      p.timestamp = p.start.instant!;
    },
  });
  const call = insertToolCall(
    h.db,
    { messageId: assistantMessageId, seq: 0, name: 'calendar_range', arguments: {} },
    NOW,
  );
  h.db
    .prepare("UPDATE chat_tool_calls SET status='ok',result_text=?,record_ids_json=?,finished_at=? WHERE id=?")
    .run('legacy upcoming event details', JSON.stringify([event.id]), NOW, call);
  const scope = {
    selection: { at: NOW, zone: 'UTC', intent: 'past' as const, expand: false, to: NOW },
    rows: new Set([call]),
  };
  expect(materializeAskEvidence(h.db, [call], scope).results.get(call)).not.toContain('upcoming event details');
  expect(materializeToolResult(h.db, call).text).toBe('legacy upcoming event details');
});
