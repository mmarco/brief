/**
 * The bounded upgrade of existing saved evidence (retain-deleted-source-records, plan section 8; design Decision 6).
 *
 * Every case starts from a POPULATED profile held at migration 078 and written by the code paths of that schema:
 * the real SourceIngestion (registry semantics: a deletion removed content) and the real chat writers (Ask-owned
 * copies in `body_snapshot` / `entry_json` and raw `result_text`). The profile is then opened by the current build,
 * which applies 079 and nothing else, and converted by `backfillSourceVersionsPage` alone: no connector, no network,
 * no permission prompt.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LATEST_SCHEMA_VERSION, open, readProfileVersion, type Db } from '../index';
import { openAt } from '../testing/openAt';
import { beginSourceOperation, ensureSourceAccount, getSourceConnection, setSourceEnabled } from './sourceAccounts';
import { readSourceRecords } from './sourceRecords';
import { RETRIEVAL_REPOSITORIES } from './sourceRetrieval';
import { getSourceLifecycle, deletedAtSourceStatuses } from './sourceLifecycle';
import { acceptRecordDeletion, previewRecordDeletion, runRecordPurgePages } from './sourceRecordPurge';
import { beginSourceDisconnect, finishSourceAccountDeletion, removeSourceRecords } from './sourceRetention';
import {
  BACKFILL_RETRY_DELAYS_MS,
  backfillSourceVersionsPage,
  backfillSourceVersionsPageRetrying,
  sourceVersionBackfillStatus,
} from './sourceVersionBackfill';
import Database from 'better-sqlite3';
import { SourceIngestion } from '../../index/sourceIngestion';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { deletedWhatsappPayload } from '../../connectors/whatsapp/source-mapper';
import {
  createChatWithFirstTurn,
  finishToolCall,
  getChat,
  insertAssistantMessage,
  insertToolCall,
  regenerateAnswer,
  setChatHead,
} from '../ask/chats';
import { materializeToolResult, purgeAccountLegacyEvidencePage } from '../ask/sourceEvidence';
import { UNAVAILABLE_TOOL_RESULT } from '../../shared/web/sourceLifecycle';
import { ragIndexing, stepRagIndex } from '../rag/indexer';
import { runRagSearch } from '../rag/search';
import { searchCurrentSources } from '../search';
import { getRecords } from '../../mcp/tools/getRecord';
import { toolDeps } from '../../mcp/tools/testing';
import { listInboxSource } from './sourceInspection';
import { isInboxSource } from '../inbox/inboxMembership';
import { OBSIDIAN_MISSING_REASON } from '../../source/sourceDeletion';
import type { SourceEntry } from '../../shared/web/types';
import type { SourceKind, SourceMutation, SourcePayload } from '../../source/contract';

const NOW = Date.parse('2026-10-18T12:00:00Z');

const count = (db: Db, sql: string, ...args: unknown[]): number =>
  (db.prepare(`SELECT count(*) n FROM (${sql})`).get(...args) as { n: number }).n;

/** Every text column of every table holding `word`: the independent-copy leak check. */
function tablesHolding(db: Db, word: string): string[] {
  const out: string[] = [];
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all() as Array<{
    name: string;
  }>;
  for (const { name } of tables) {
    let columns: Array<{ name: string }>;
    try {
      columns = db.prepare(`SELECT name FROM pragma_table_info(?)`).all(name) as Array<{ name: string }>;
    } catch {
      continue;
    }
    for (const col of columns) {
      let hit: unknown;
      try {
        hit = db.prepare(`SELECT 1 FROM "${name}" WHERE CAST("${col.name}" AS TEXT) LIKE ? LIMIT 1`).get(`%${word}%`);
      } catch {
        continue;
      }
      if (hit) out.push(`${name}.${col.name}`);
    }
  }
  return out;
}

function accountKeyOf(source: SourceKind): string {
  const p = fixturePayload('a', source) as { accountKey?: unknown };
  return typeof p.accountKey === 'string' ? p.accountKey : 'fixture';
}

/** One source account on the old profile, written by the real ingestion of that schema. */
function oldAccount(db: Db, source: SourceKind) {
  const accountId = ensureSourceAccount(db, source, accountKeyOf(source)).id;
  setSourceEnabled(db, accountId, true);
  beginSourceOperation(db, accountId, 'main');
  const ingest = new SourceIngestion(
    db,
    { [source]: RETRIEVAL_REPOSITORIES[source] },
    { limits: { records: 1000, bytes: 10_000_000 }, now: () => NOW },
  );
  let sequence = 0;
  const delivered = new Map<string, SourcePayload>();
  const send = (mutations: SourceMutation[]): void => {
    const c = getSourceConnection(db, accountId);
    const n = sequence++;
    ingest.accept(
      {
        contractVersion: 1,
        source,
        accountId,
        streamId: 'main',
        ingestionOperationId: c.ingestion_operation_id!,
        generation: c.generation,
        batchId: `b-${n}`,
        sequence: n,
        checkpoint: { cursor: n },
        type: 'batch',
        terminal: false,
        mutations,
      },
      'available',
    );
  };
  const record = (key: string) => {
    const nativeKey = (delivered.get(key) ?? fixturePayload(key, source)).nativeKey;
    return readSourceRecords(db, accountId, [nativeKey]).get(nativeKey)!;
  };
  return {
    accountId,
    deliver(key: string, body: string, title?: string): void {
      const p = {
        ...fixturePayload(key, source),
        ...(title === undefined ? {} : { title }),
        body,
        bodyStatus: 'ok',
      } as SourcePayload;
      delivered.set(key, p);
      send([{ type: 'upsert', payload: p }]);
    },
    deleteAtSource(key: string): void {
      const last = delivered.get(key)!;
      if (last.source === 'whatsapp')
        send([{ type: 'upsert', payload: deletedWhatsappPayload(last, { at: NOW - 5, reason: 'sender-deleted' }) }]);
      else send([{ type: 'delete', nativeKey: last.nativeKey }]);
    },
    record,
    send,
    payload: (key: string): SourcePayload => delivered.get(key)!,
  };
}

/** A sent entry exactly as the tools build it: the record's identity, its revision then and the text sent. */
function sentEntry(
  args: { recordId: string; accountId: string; source: SourceKind; revision: number },
  text: string,
  title: string,
): SourceEntry {
  return {
    contentId: args.recordId,
    source: args.source,
    reference: { kind: 'source', source: args.source, accountId: args.accountId, recordId: args.recordId },
    sentRevision: args.revision,
    context: 'work',
    timestamp: 100,
    title,
    threadId: null,
    bodyStatus: 'ok',
    deepLink: null,
    participants: [{ name: 'Okapi', identifiers: ['okapi@zz.test'] }],
    metadataLines: [],
    topics: [],
    bodyMd: text,
  };
}

interface Sent {
  entry: SourceEntry;
  sentAs: 'snippet' | 'whole';
}

/** One answer whose tool calls are written by the 078 chat code (Ask-owned copies and raw result text). */
function oldAnswer(db: Db, question: string, calls: Array<{ resultText: string; sent: Sent[]; name?: string }>) {
  const { chatId, userMessageId } = createChatWithFirstTurn(db, { question }, NOW);
  const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId: userMessageId }, NOW);
  const callIds = calls.map((c, seq) => {
    const name = c.name ?? 'get_record';
    const id = insertToolCall(db, { messageId: assistantMessageId, seq, name, arguments: {} }, NOW);
    finishToolCall(db, { toolCallId: id, ok: true, resultText: c.resultText, sent: c.sent }, NOW);
    return id;
  });
  return { chatId, userMessageId, assistantMessageId, callIds };
}

const recordJson = (id: string, text: string): string => JSON.stringify({ records: [{ id, text }] });

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-version-backfill-'));
  path = join(dir, 'brief.db');
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/**
 * The populated 078 profile every case upgrades:
 * - gmail `cur`: current, sent whole at its current revision (two identical copies in two chats);
 * - gmail `old`: sent as a snippet at revision 1, then edited (revision 2);
 * - gmail `gone`: sent whole, then deleted at source before the upgrade (registry tombstone, content removed);
 * - `ghost`: a snippet whose record and account no longer exist (registry row gone), in two branches;
 * - `orphan`: a whole copy with no account and no registry row at all;
 * - one call whose result is JSON of both `cur` and `old` (separable), one unparseable text naming both;
 * - whatsapp `wa`: sent whole, then deleted by its sender before the upgrade (body erased at source).
 */
function seedOldProfile() {
  const db = openAt(path, 78);
  const gmail = oldAccount(db, 'gmail');
  gmail.deliver('cur', 'current kiwiword body', 'Kiwititle');
  gmail.deliver('old', 'first okapiword draft', 'Okapititle');
  const oldV1 = gmail.record('old');
  gmail.deliver('gone', 'vanished lemurword body', 'Lemurtitle');
  const gone = gmail.record('gone');
  const cur = gmail.record('cur');
  const wa = oldAccount(db, 'whatsapp');
  wa.deliver('wa', 'whisper tapirword text');
  const waRecord = wa.record('wa');

  const ref = (r: { id: string; account_id: string; revision: number }, source: SourceKind = 'gmail') => ({
    recordId: r.id,
    accountId: r.account_id,
    source,
    revision: r.revision,
  });
  const curEntry = sentEntry(ref(cur), 'current kiwiword body', 'Kiwititle');
  const oldSnippet = sentEntry(ref(oldV1), 'first okapiword', 'Okapititle');
  const goneEntry = sentEntry(ref(gone), 'vanished lemurword body', 'Lemurtitle');
  const waEntry = sentEntry(ref(waRecord, 'whatsapp'), 'whisper tapirword text', 'Tapir');
  const ghostRef = { recordId: 'ghost-record', accountId: 'gone-account', source: 'gmail' as const, revision: 3 };
  const ghostA = sentEntry(ghostRef, 'ghost snippet quaggaword', 'Quaggatitle');
  const ghostB = sentEntry(ghostRef, 'another ghost snippet quaggaword variant', 'Quaggatitle');
  const orphan = sentEntry(
    { recordId: 'orphan-record', accountId: 'nobody', source: 'gmail', revision: 2 },
    'orphan dodoword copy',
    'Dodotitle',
  );

  const one = oldAnswer(db, 'Plan?', [
    { resultText: recordJson(cur.id, 'current kiwiword body'), sent: [{ entry: curEntry, sentAs: 'whole' }] },
    { resultText: recordJson(oldV1.id, 'first okapiword'), sent: [{ entry: oldSnippet, sentAs: 'snippet' }] },
    {
      resultText: recordJson('ghost-record', 'ghost snippet quaggaword'),
      sent: [{ entry: ghostA, sentAs: 'snippet' }],
    },
    {
      resultText: JSON.stringify({
        records: [
          { id: cur.id, text: 'current kiwiword body' },
          { id: oldV1.id, text: 'first okapiword' },
        ],
      }),
      sent: [
        { entry: curEntry, sentAs: 'whole' },
        { entry: oldSnippet, sentAs: 'snippet' },
      ],
    },
    {
      resultText: `cur: current kiwiword body; old: first okapiword`,
      sent: [
        { entry: curEntry, sentAs: 'whole' },
        { entry: oldSnippet, sentAs: 'snippet' },
      ],
    },
  ]);
  // A regenerated branch: the same ghost record, a different snippet.
  const branch = regenerateAnswer(db, { userMessageId: one.userMessageId }, NOW);
  const branchCall = insertToolCall(
    db,
    { messageId: branch.assistantMessageId, seq: 0, name: 'search', arguments: {} },
    NOW,
  );
  finishToolCall(
    db,
    {
      toolCallId: branchCall,
      ok: true,
      resultText: recordJson('ghost-record', 'another ghost snippet quaggaword variant'),
      sent: [{ entry: ghostB, sentAs: 'snippet' }],
    },
    NOW,
  );
  setChatHead(db, one.chatId, one.assistantMessageId);
  // An exact whole copy of `cur` in a second chat, plus the deleted and the WhatsApp records and the orphan.
  const two = oldAnswer(db, 'Again?', [
    { resultText: recordJson(cur.id, 'current kiwiword body'), sent: [{ entry: curEntry, sentAs: 'whole' }] },
    { resultText: recordJson(gone.id, 'vanished lemurword body'), sent: [{ entry: goneEntry, sentAs: 'whole' }] },
    { resultText: recordJson(waRecord.id, 'whisper tapirword text'), sent: [{ entry: waEntry, sentAs: 'whole' }] },
    { resultText: recordJson('orphan-record', 'orphan dodoword copy'), sent: [{ entry: orphan, sentAs: 'whole' }] },
  ]);
  // Old Ask copies never recorded an account for this one (older reference shape).
  db.prepare("UPDATE chat_context_items SET source_account_id=NULL WHERE source_record_id='orphan-record'").run();

  // After the sends: an edit, a deletion at source and a sender's deletion, all before the upgrade.
  gmail.deliver('old', 'second okapiword revision', 'Okapititle');
  gmail.deleteAtSource('gone');
  // A build before 079 removed a deleted record's typed rows with its registry tombstone (the current ingestion,
  // held below 079 here, keeps registry semantics only).
  db.transaction(() => RETRIEVAL_REPOSITORIES.gmail.remove(db, gmail.record('gone')))();
  wa.deleteAtSource('wa');
  // The ghost's account and registry row are gone (an account removed by a build before 079).
  db.close();
  return {
    gmailAccount: gmail.accountId,
    waAccount: wa.accountId,
    ids: { cur: cur.id, old: oldV1.id, gone: gone.id, wa: waRecord.id, ghost: 'ghost-record', orphan: 'orphan-record' },
    one,
    two,
    branchCall,
    branchMessage: branch.assistantMessageId,
  };
}

function runAll(db: Db, limit = 50): number {
  let pages = 0;
  for (;;) {
    pages++;
    const page = backfillSourceVersionsPage(db, limit);
    expect(page.processed).toBeLessThanOrEqual(limit);
    if (page.done) return pages;
    if (pages > 1000) throw new Error('backfill did not finish');
  }
}

function itemOf(db: Db, chatId: string, recordId: string, messageId?: string) {
  const chat = getChat(db, chatId)!;
  const items = chat.items.filter(
    (i) => i.reference?.recordId === recordId && (!messageId || i.messageId === messageId),
  );
  if (items.length !== 1) throw new Error(`expected one item for ${recordId}, got ${items.length}`);
  return items[0]!;
}

const legacyColumns = (db: Db): number =>
  count(db, "SELECT 1 FROM chat_context_items WHERE body_snapshot<>'' OR entry_json<>'{}' OR title IS NOT NULL");
const rawResults = (db: Db): number => count(db, 'SELECT 1 FROM chat_tool_calls WHERE result_text IS NOT NULL');

async function freshSearchIds(db: Db, text: string): Promise<string[]> {
  for (let pass = 0; pass < 20 && ragIndexing(db); pass++) await stepRagIndex(db);
  const results = await searchCurrentSources(
    db,
    text,
    {
      query: async (request) =>
        runRagSearch(
          db,
          request.query,
          request.k ?? 8,
          request.mode ?? 'hybrid',
          null,
          'model-unavailable',
          ragIndexing(db),
          request.scope,
        ),
    },
    undefined,
    { region: 'US', now: () => NOW },
  );
  return (results.sourceHits ?? []).map((h) => h.recordId);
}

describe('bounded upgrade of existing saved evidence', () => {
  it('opens the populated 078 profile without converting anything, then converts in bounded pages', () => {
    seedOldProfile();
    const db = open(path);
    try {
      // The startup migration scans nothing: no version, representation or association yet.
      expect(count(db, 'SELECT 1 FROM source_record_versions')).toBe(0);
      expect(count(db, 'SELECT 1 FROM source_evidence_representations')).toBe(0);
      expect(count(db, 'SELECT 1 FROM ask_source_version_refs')).toBe(0);
      expect(sourceVersionBackfillStatus(db)).toMatchObject({ complete: false, examined: 0 });
      for (const bad of [0, 51, 1.5, -1, Number.NaN])
        expect(() => backfillSourceVersionsPage(db, bad)).toThrow('invalid-backfill-page-limit');
      const first = backfillSourceVersionsPage(db, 50);
      expect(first.processed).toBeLessThanOrEqual(50);
      runAll(db, 2);
      expect(sourceVersionBackfillStatus(db)).toMatchObject({ complete: true, phase: null });
      expect(legacyColumns(db)).toBe(0);
      expect(rawResults(db)).toBe(0);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      // Older builds refuse it: its version is this build's, past every build that predates 079.
      expect(readProfileVersion(path)).toBe(LATEST_SCHEMA_VERSION);
      expect(LATEST_SCHEMA_VERSION).toBeGreaterThan(78);
    } finally {
      db.close();
    }
  });

  it('preserves exact evidence, binds verified history and labels weak provenance, without acquiring anything', async () => {
    const seed = seedOldProfile();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const db = open(path);
    try {
      const before = getChat(db, seed.one.chatId)!;
      const beforeTwo = getChat(db, seed.two.chatId)!;
      const resultsBefore = [...seed.one.callIds, ...seed.two.callIds, seed.branchCall].map(
        (id) => materializeToolResult(db, id).text,
      );
      runAll(db);
      expect(fetchSpy).not.toHaveBeenCalled();

      // Current record: its stored content is captured as an acquired version, and the copy is bound to it.
      const cur = itemOf(db, seed.one.chatId, seed.ids.cur);
      expect(cur).toMatchObject({ sentAs: 'whole', provenance: 'acquired', lifecycle: 'current' });
      expect(cur.entry.bodyMd).toBe('current kiwiword body');
      expect(cur.entry.title).toBe('Kiwititle');
      // Two exact whole copies in two chats share one representation.
      expect(
        count(
          db,
          `SELECT DISTINCT r.representation_id FROM ask_source_version_refs r WHERE r.record_id=? AND r.context_item_id IS NOT NULL`,
          seed.ids.cur,
        ),
      ).toBe(1);

      // Edited after the send: a historical version at the revision sent, never the current text.
      const old = itemOf(db, seed.one.chatId, seed.ids.old);
      expect(old).toMatchObject({ sentAs: 'snippet', provenance: 'legacy-historical' });
      expect(old.entry.bodyMd).toBe('first okapiword');
      expect(
        db
          .prepare(
            'SELECT provenance,source_revision,value_json FROM source_record_versions WHERE record_id=? AND provenance LIKE ?',
          )
          .all(seed.ids.old, 'legacy-%'),
      ).toEqual([{ provenance: 'legacy-historical', source_revision: 1, value_json: null }]);

      // Lost account and revision: labelled legacy evidence for its citations only, exact text, no record invented.
      const legacyView = itemOf(db, seed.one.chatId, seed.ids.ghost, seed.one.assistantMessageId);
      expect(legacyView.sentAs).toBe('snippet');
      expect(legacyView.provenance).toBe('legacy-unverified');
      expect(legacyView.entry.bodyMd).toBe('ghost snippet quaggaword');
      expect(count(db, 'SELECT 1 FROM source_records WHERE id=?', seed.ids.ghost)).toBe(0);
      expect(
        count(db, 'SELECT 1 FROM source_record_versions WHERE record_id=? AND value_json IS NOT NULL', seed.ids.ghost),
      ).toBe(0);
      // Its historical account is kept as the version's owner; an unmapped copy guesses none.
      expect(
        db.prepare('SELECT DISTINCT account_id FROM source_record_versions WHERE record_id=?').all(seed.ids.ghost),
      ).toEqual([{ account_id: 'gone-account' }]);
      expect(
        db.prepare('SELECT DISTINCT account_id FROM source_record_versions WHERE record_id=?').all(seed.ids.orphan),
      ).toEqual([{ account_id: null }]);
      expect(itemOf(db, seed.two.chatId, seed.ids.orphan)).toMatchObject({ provenance: 'legacy-unverified' });
      // The other branch keeps its own different snippet.
      setChatHead(db, seed.one.chatId, seed.branchMessage);
      expect(itemOf(db, seed.one.chatId, seed.ids.ghost, seed.branchMessage).entry.bodyMd).toBe(
        'another ghost snippet quaggaword variant',
      );
      setChatHead(db, seed.one.chatId, seed.one.assistantMessageId);

      // Deleted at source before the upgrade: the exact sent copy survives; no content is claimed for the record.
      const gone = itemOf(db, seed.two.chatId, seed.ids.gone);
      expect(gone).toMatchObject({ provenance: 'legacy-historical' });
      expect(gone.entry.bodyMd).toBe('vanished lemurword body');
      expect(getSourceLifecycle(db, seed.ids.gone)?.state).not.toBe('deleted-at-source');

      // WhatsApp's sender deletion erased the body: lifecycle says so, no version is fabricated or shown as retained.
      expect(getSourceLifecycle(db, seed.ids.wa)).toMatchObject({
        state: 'deleted-at-source',
        reason: 'sender-deleted',
      });
      expect(
        count(db, 'SELECT 1 FROM source_record_versions WHERE record_id=? AND value_json IS NOT NULL', seed.ids.wa),
      ).toBe(0);
      expect(deletedAtSourceStatuses(db, [seed.ids.wa]).size).toBe(0);
      expect(itemOf(db, seed.two.chatId, seed.ids.wa).entry.bodyMd).toBe('whisper tapirword text');
      // It stays out of active Inbox, as section 3 rules for a WhatsApp tombstone.
      if (isInboxSource('whatsapp'))
        for (const unread of [false, true])
          expect(
            listInboxSource(db, { source: 'whatsapp', accountId: seed.waAccount, limit: 50, unread }, NOW).rows.map(
              (r) => r.id,
            ),
          ).not.toContain(seed.ids.wa);

      // Historical attachment facts stay absent, never confirmed empty.
      expect(cur.entry.attachmentFacts).toBeUndefined();
      expect(cur.entry.attachmentSummary).toBeUndefined();

      // Citation identities and every saved result are byte-identical.
      const after = getChat(db, seed.one.chatId)!;
      expect(after.items.map((i) => [i.id, i.contentId, i.sentAs])).toEqual(
        before.items.map((i) => [i.id, i.contentId, i.sentAs]),
      );
      expect(after.messages.map((m) => m.content)).toEqual(before.messages.map((m) => m.content));
      expect(getChat(db, seed.two.chatId)!.items.map((i) => i.entry.bodyMd)).toEqual(
        beforeTwo.items.map((i) => i.entry.bodyMd),
      );
      expect(
        [...seed.one.callIds, ...seed.two.callIds, seed.branchCall].map((id) => materializeToolResult(db, id).text),
      ).toEqual(resultsBefore);

      // Legacy evidence never becomes a fresh record: not in Search, not readable by the record tools.
      const fresh = await freshSearchIds(db, 'quaggaword');
      expect(fresh).not.toContain(legacyView.reference!.recordId);
      const read = await getRecords(toolDeps(db), { ids: [seed.ids.ghost, seed.ids.orphan] });
      expect(JSON.stringify(read)).not.toMatch(/quaggaword|dodoword/);
    } finally {
      db.close();
    }
  });

  it('a note missing from its vault before the upgrade keeps its held content as a retained Deleted at source version', () => {
    const old = openAt(path, 78);
    const vault = oldAccount(old, 'obsidian');
    vault.deliver('note', 'held marmotword note');
    const id = vault.record('note').id;
    vault.send([
      {
        type: 'upsert',
        payload: { ...vault.payload('note'), removedAt: NOW - 9, removedReason: 'missing' } as SourcePayload,
      },
    ]);
    vault.deliver('kept', 'present vole note');
    const kept = vault.record('kept').id;
    old.close();
    const db = open(path);
    try {
      runAll(db);
      expect(getSourceLifecycle(db, id)).toMatchObject({
        state: 'deleted-at-source',
        reason: OBSIDIAN_MISSING_REASON,
        observedAt: NOW - 9,
      });
      // The source's own mark proved it, and the content was still held: retained history, never refetched.
      expect(deletedAtSourceStatuses(db, [id]).has(id)).toBe(true);
      expect(
        (
          db
            .prepare("SELECT value_json FROM source_record_versions WHERE record_id=? AND provenance='acquired'")
            .get(id) as {
            value_json: string;
          }
        ).value_json,
      ).toContain('marmotword');
      expect(getSourceLifecycle(db, kept)).toMatchObject({ state: 'current', epoch: 0 });
    } finally {
      db.close();
    }
  });

  it('purges every known variant of a legacy identity, by its historical record ID, with or without an account', async () => {
    const seed = seedOldProfile();
    const db = open(path);
    try {
      runAll(db);
      const preview = previewRecordDeletion(db, seed.ids.ghost)!;
      // Both branches' snippets are variants of the one historical identity.
      // Legacy evidence is Ask evidence, not acquired content: the preview names it as such (section 9).
      expect(preview.evidenceCount).toBeGreaterThanOrEqual(1);
      expect(preview.versionCount).toBe(0);
      expect(
        count(
          db,
          'SELECT 1 FROM source_evidence_representations r JOIN source_record_versions v ON v.id=r.version_id WHERE v.record_id=?',
          seed.ids.ghost,
        ),
      ).toBeGreaterThanOrEqual(2);
      const job = acceptRecordDeletion(db, preview, NOW);
      expect(runRecordPurgePages(db, job.id).status).toBe('complete');
      expect(tablesHolding(db, 'quaggaword')).toEqual([]);
      expect(itemOf(db, seed.one.chatId, seed.ids.ghost, seed.one.assistantMessageId)).toMatchObject({
        lifecycle: 'deleted-from-brief',
        entry: { title: null, bodyMd: '' },
      });
      // The unmapped copy: purgeable by its record ID alone.
      const orphan = acceptRecordDeletion(db, previewRecordDeletion(db, seed.ids.orphan)!, NOW);
      expect(runRecordPurgePages(db, orphan.id).status).toBe('complete');
      expect(tablesHolding(db, 'dodoword')).toEqual([]);
      // Generated answers and unrelated evidence stay.
      expect(itemOf(db, seed.one.chatId, seed.ids.cur).entry.bodyMd).toBe('current kiwiword body');
    } finally {
      db.close();
    }
  });

  it('separable legacy results lose only the purged record; an unparseable one is redacted whole', () => {
    const seed = seedOldProfile();
    const db = open(path);
    try {
      runAll(db);
      const [, , , separable, unparseable] = seed.one.callIds as [string, string, string, string, string];
      expect(
        db.prepare('SELECT kind FROM ask_tool_result_manifests WHERE tool_call_id=? ORDER BY segment').all(unparseable),
      ).toEqual([{ kind: 'result' }]);
      const job = acceptRecordDeletion(db, previewRecordDeletion(db, seed.ids.old)!, NOW);
      runRecordPurgePages(db, job.id);
      const kept = materializeToolResult(db, separable);
      expect(kept.text).toContain('kiwiword');
      expect(kept.text).not.toContain('okapiword');
      expect(kept.purgedRecordIds).toEqual([seed.ids.old]);
      expect(JSON.parse(kept.text)).toBeTruthy();
      expect(materializeToolResult(db, unparseable).text).toBe(UNAVAILABLE_TOOL_RESULT);
      expect(
        tablesHolding(db, 'okapiword').filter(
          (t) => t.startsWith('chat_') || t.startsWith('ask_') || t.startsWith('source_evidence'),
        ),
      ).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('a Delete from Brief accepted mid-conversion wins: no page writes the record’s evidence back', () => {
    const seed = seedOldProfile();
    const db = open(path);
    try {
      // The records phase runs; then the user deletes `cur` before its copies are converted.
      while (sourceVersionBackfillStatus(db).phase === 'records') backfillSourceVersionsPage(db, 50);
      const job = acceptRecordDeletion(db, previewRecordDeletion(db, seed.ids.cur)!, NOW);
      // Denied at once, before conversion or any purge page.
      expect(itemOf(db, seed.one.chatId, seed.ids.cur).lifecycle).toBe('deleted-from-brief');
      expect(materializeToolResult(db, seed.one.callIds[0]!).text).not.toContain('kiwiword');
      runAll(db);
      expect(itemOf(db, seed.two.chatId, seed.ids.cur)).toMatchObject({
        lifecycle: 'deleted-from-brief',
        entry: { bodyMd: '' },
      });
      runRecordPurgePages(db, job.id);
      expect(tablesHolding(db, 'kiwiword').filter((t) => !t.startsWith('rag_'))).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('account Delete reaches the account’s legacy evidence before and after conversion', () => {
    const seed = seedOldProfile();
    const db = open(path);
    try {
      // Before any conversion: the deleted record's copy belongs to the account and goes with it.
      beginSourceDisconnect(db, 'gmail', 'delete', seed.gmailAccount);
      removeSourceRecords(db, 'gmail', seed.gmailAccount);
      finishSourceAccountDeletion(db, 'gmail', seed.gmailAccount);
      for (const word of ['lemurword', 'kiwiword', 'okapiword'])
        expect(
          tablesHolding(db, word).filter(
            (t) => t.startsWith('chat_') || t.startsWith('ask_') || t.startsWith('source_'),
          ),
        ).toEqual([]);
      expect(itemOf(db, seed.two.chatId, seed.ids.gone)).toMatchObject({
        lifecycle: 'deleted-from-brief',
        entry: { bodyMd: '' },
      });
      runAll(db);
      expect(itemOf(db, seed.two.chatId, seed.ids.gone).lifecycle).toBe('deleted-from-brief');
      // Other accounts' and unmapped evidence is untouched.
      expect(itemOf(db, seed.two.chatId, seed.ids.wa).entry.bodyMd).toBe('whisper tapirword text');
      expect(itemOf(db, seed.two.chatId, seed.ids.orphan).entry.bodyMd).toBe('orphan dodoword copy');
    } finally {
      db.close();
    }
  });

  it('stamps the content-free associations account Delete writes with the injected clock', () => {
    const seed = seedOldProfile();
    const db = open(path);
    try {
      beginSourceDisconnect(db, 'gmail', 'delete', seed.gmailAccount);
      expect(purgeAccountLegacyEvidencePage(db, seed.gmailAccount, 50, NOW + 7)).toBeGreaterThan(0);
      expect(
        db
          .prepare(
            `SELECT DISTINCT r.created_at FROM ask_source_version_refs r JOIN chat_context_items i ON i.id=r.context_item_id
             WHERE i.source_account_id=?`,
          )
          .all(seed.gmailAccount),
      ).toEqual([{ created_at: NOW + 7 }]);
    } finally {
      db.close();
    }
  });

  it('account Delete after conversion purges the account’s converted legacy versions', () => {
    const seed = seedOldProfile();
    const db = open(path);
    try {
      runAll(db);
      expect(itemOf(db, seed.two.chatId, seed.ids.gone).entry.bodyMd).toBe('vanished lemurword body');
      beginSourceDisconnect(db, 'gmail', 'delete', seed.gmailAccount);
      removeSourceRecords(db, 'gmail', seed.gmailAccount);
      finishSourceAccountDeletion(db, 'gmail', seed.gmailAccount);
      expect(tablesHolding(db, 'lemurword')).toEqual([]);
      expect(itemOf(db, seed.two.chatId, seed.ids.gone).lifecycle).toBe('deleted-from-brief');
    } finally {
      db.close();
    }
  });

  it('reaches a record’s older saved copies and their calls through indexes, never by scanning every copy', () => {
    const db = open(path);
    try {
      const plan = (sql: string): string =>
        (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all({ id: 'r', account: 'a' }) as Array<{ detail: string }>)
          .map((p) => p.detail)
          .join(' | ');
      expect(plan('SELECT 1 FROM chat_context_items WHERE COALESCE(source_record_id,content_id)=@id')).toMatch(
        /USING (COVERING )?INDEX chat_context_items_record/,
      );
      const calls = plan(
        `SELECT 1 FROM chat_tool_calls WHERE message_id IN
           (SELECT message_id FROM chat_context_items WHERE COALESCE(source_record_id,content_id)=@id)`,
      );
      expect(calls).not.toMatch(/SCAN chat_tool_calls/);
      expect(calls).not.toMatch(/SCAN chat_context_items/);
      expect(
        plan("SELECT 1 FROM chat_context_items i WHERE i.reference_kind='source' AND i.source_account_id=@account"),
      ).toMatch(/USING (COVERING )?INDEX chat_context_source_reference/);
    } finally {
      db.close();
    }
  });

  it('resumes an interrupted conversion idempotently: no duplicate versions, lost citations or restored purges', () => {
    seedOldProfile();
    const reference = join(dir, 'reference.db');
    // The same profile converted in one go, for comparison.
    let db = open(path);
    db.close();
    const copy = (from: string, to: string): void => {
      const src = open(from);
      src.prepare('VACUUM INTO ?').run(to);
      src.close();
    };
    copy(path, reference);
    const straight = open(reference);
    runAll(straight);
    const shape = (d: Db) => ({
      versions: count(d, 'SELECT 1 FROM source_record_versions'),
      representations: count(d, 'SELECT 1 FROM source_evidence_representations'),
      refs: count(d, 'SELECT 1 FROM ask_source_version_refs'),
      manifests: count(d, 'SELECT 1 FROM ask_tool_result_manifests'),
      lifecycle: count(d, 'SELECT 1 FROM source_record_lifecycle'),
    });
    const expected = shape(straight);
    straight.close();

    // One item per page, the app "stopping" (closing) after every page.
    for (let i = 0; i < 1000; i++) {
      db = open(path);
      const page = backfillSourceVersionsPage(db, 1);
      db.close();
      if (page.done) break;
    }
    db = open(path);
    try {
      expect(shape(db)).toEqual(expected);
      // Pages after completion change nothing.
      expect(backfillSourceVersionsPage(db, 50)).toEqual({ processed: 0, done: true });
      expect(shape(db)).toEqual(expected);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe('bounded upgrade: review fixes', () => {
  /** Run pages until the upgrade reaches `phase` (or is done). */
  const until = (db: Db, phase: string): void => {
    for (let i = 0; i < 1000 && sourceVersionBackfillStatus(db).phase !== phase; i++)
      if (backfillSourceVersionsPage(db, 50).done) return;
  };

  it('keeps a legacy result whose tool puts record-derived values outside record objects whole, so a purge redacts it all', async () => {
    const old = openAt(path, 78);
    const gmail = oldAccount(old, 'gmail');
    gmail.deliver('card', 'card body');
    const card = gmail.record('card');
    const entry = sentEntry(
      { recordId: card.id, accountId: card.account_id, source: 'gmail', revision: card.revision },
      'Okapina card',
      'Okapina',
    );
    // get_contact's 078 shape: the card's address also sits in the Contact's aggregate list, outside the card object.
    const resultText = JSON.stringify({
      contactId: 'contact-1',
      name: 'Okapina Zuul',
      emails: ['zebrafinchmail@zz.test'],
      cards: [{ id: card.id, fields: { emails: ['zebrafinchmail@zz.test'] } }],
    });
    const answer = oldAnswer(old, 'Who?', [{ name: 'get_contact', resultText, sent: [{ entry, sentAs: 'whole' }] }]);
    old.close();
    const db = open(path);
    try {
      runAll(db);
      const call = answer.callIds[0]!;
      expect(materializeToolResult(db, call).text).toBe(resultText);
      expect(db.prepare('SELECT kind FROM ask_tool_result_manifests WHERE tool_call_id=?').all(call)).toEqual([
        { kind: 'result' },
      ]);
      const job = acceptRecordDeletion(db, previewRecordDeletion(db, card.id)!, NOW);
      runRecordPurgePages(db, job.id);
      expect(materializeToolResult(db, call).text).toBe(UNAVAILABLE_TOOL_RESULT);
      expect(materializeToolResult(db, call).text).not.toContain('zebrafinchmail');
      expect(count(db, "SELECT 1 FROM ask_tool_result_manifests WHERE text LIKE '%zebrafinchmail%'")).toBe(0);
      expect(tablesHolding(db, 'zebrafinchmail')).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('counts an item it cannot convert as skipped, logs a fixed code and never reports a clean finish', () => {
    const seed = seedOldProfile();
    const db = open(path);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const readStored = RETRIEVAL_REPOSITORIES.gmail.readStored;
    vi.spyOn(RETRIEVAL_REPOSITORIES.gmail, 'readStored').mockImplementation((d, record) => {
      if (record.id === seed.ids.cur) throw new Error(`cannot decode ${record.id} kiwiword`);
      return readStored.call(RETRIEVAL_REPOSITORIES.gmail, d, record);
    });
    try {
      runAll(db);
      const status = sourceVersionBackfillStatus(db);
      expect(status).toMatchObject({ complete: true, phase: null });
      expect(status.skipped).toBe(1);
      const lines = warn.mock.calls.map((c) => c.join(' '));
      expect(lines).toContain('[upgrade] item skipped: item-unreadable');
      expect(lines.join('\n')).not.toMatch(new RegExp(`${seed.ids.cur}|kiwiword`));
      // The skipped record stays as it was: no version, current, readable as before.
      expect(
        count(db, 'SELECT 1 FROM source_record_versions WHERE record_id=? AND value_json IS NOT NULL', seed.ids.cur),
      ).toBe(0);
    } finally {
      db.close();
    }
  });

  it('counts records, not items, toward the 50-record budget; a call with more than 50 records gets its own transaction', () => {
    const db = open(path);
    try {
      const { userMessageId } = createChatWithFirstTurn(db, { question: 'Many?' }, NOW);
      const { assistantMessageId } = insertAssistantMessage(db, { parentMessageId: userMessageId }, NOW);
      const legacyCall = (seq: number, ids: string[]): string => {
        const id = insertToolCall(db, { messageId: assistantMessageId, seq, name: 'get_record', arguments: {} }, NOW);
        db.prepare("UPDATE chat_tool_calls SET status='ok',result_text=?,record_ids_json=? WHERE id=?").run(
          JSON.stringify({ records: ids.map((r) => ({ id: r, text: 'x' })) }),
          JSON.stringify(ids),
          id,
        );
        return id;
      };
      const ids = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}-${i}`);
      const big = legacyCall(0, ids('big', 60));
      const a = legacyCall(1, ids('a', 30));
      const b = legacyCall(2, ids('b', 30));
      until(db, 'tool-calls');
      const refs = (call: string) => count(db, 'SELECT 1 FROM ask_source_version_refs WHERE tool_call_id=?', call);
      expect(backfillSourceVersionsPage(db, 50).processed).toBe(1);
      expect([refs(big), refs(a), refs(b)]).toEqual([60, 0, 0]);
      expect(backfillSourceVersionsPage(db, 50).processed).toBe(1);
      expect([refs(a), refs(b)]).toEqual([30, 0]);
      expect(backfillSourceVersionsPage(db, 50).processed).toBe(1);
      expect(refs(b)).toBe(30);
      runAll(db);
      expect(sourceVersionBackfillStatus(db)).toMatchObject({ complete: true, skipped: 0 });
    } finally {
      db.close();
    }
  });

  it('sweeps rows a cursor passed (a rowid renumbered below it) before a phase is done', () => {
    const seed = seedOldProfile();
    const db = open(path);
    try {
      until(db, 'context-items');
      // The walk is under way: its cursor has passed the first rows.
      expect(backfillSourceVersionsPage(db, 2).processed).toBe(2);
      const chat = (
        db.prepare('SELECT chat_id FROM chat_messages WHERE id=?').get(seed.one.userMessageId) as {
          chat_id: string;
        }
      ).chat_id;
      // A saved copy that now sits below the cursor, as a VACUUM renumbering can leave one.
      db.prepare(
        `INSERT INTO chat_context_items(rowid,id,chat_id,message_id,content_id,source,context,title,content_timestamp,entry_json,body_snapshot,origin,attached_at,reference_kind,source_account_id,source_record_id,source_revision,tool_call_id,sent_as)
         VALUES(-5,'below',?,?,'below-record','gmail','work','Belowtitle',1,'{"bodyStatus":"ok"}','below vicunaword copy','retrieval',1,'source','gone-account','below-record',1,NULL,'whole')`,
      ).run(chat, seed.one.userMessageId);
      until(db, 'tool-calls');
      expect(count(db, "SELECT 1 FROM ask_source_version_refs WHERE context_item_id='below'")).toBe(1);
      expect(count(db, "SELECT 1 FROM chat_context_items WHERE id='below' AND body_snapshot=''")).toBe(1);

      // The same for a call, once the tool-calls walk has passed the first rows.
      expect(backfillSourceVersionsPage(db, 1).processed).toBe(1);
      const late = insertToolCall(
        db,
        { messageId: seed.one.assistantMessageId, seq: 99, name: 'get_record', arguments: {} },
        NOW,
      );
      db.prepare('UPDATE chat_tool_calls SET rowid=-7,status=?,result_text=?,record_ids_json=? WHERE id=?').run(
        'ok',
        recordJson('below-record', 'below vicunaword copy'),
        JSON.stringify(['below-record']),
        late,
      );
      runAll(db);
      expect(count(db, 'SELECT 1 FROM ask_tool_result_manifests WHERE tool_call_id=?', late)).toBeGreaterThan(0);
      expect(count(db, 'SELECT 1 FROM chat_tool_calls WHERE id=? AND result_text IS NULL', late)).toBe(1);
      expect(sourceVersionBackfillStatus(db)).toMatchObject({ complete: true, skipped: 0 });
    } finally {
      db.close();
    }
  });

  /** A real constraint violation (SQLITE_CONSTRAINT_TRIGGER) whenever the orphan copy's association is written. */
  const refuseOrphanAssociation = (db: Db): void => {
    db.exec(`CREATE TRIGGER refuse_orphan BEFORE INSERT ON ask_source_version_refs
      WHEN NEW.context_item_id IN (SELECT id FROM chat_context_items WHERE source_record_id='orphan-record')
      BEGIN SELECT RAISE(ABORT, 'refused'); END`);
  };

  it('skips an item whose conversion violates a constraint instead of failing its page at the same cursor', () => {
    seedOldProfile();
    const db = open(path);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      refuseOrphanAssociation(db);
      runAll(db);
      expect(sourceVersionBackfillStatus(db)).toMatchObject({ complete: true, phase: null, skipped: 1 });
      expect(warn.mock.calls.map((c) => c.join(' '))).toContain('[upgrade] item skipped: item-constraint');
      // The refused copy is left exactly as it was before the upgrade.
      expect(
        count(db, "SELECT 1 FROM chat_context_items WHERE source_record_id='orphan-record' AND body_snapshot<>''"),
      ).toBe(1);
    } finally {
      db.close();
    }
  });

  it('reads a chat phase’s candidates before taking the write lock and counts skipped items from the final pass', () => {
    seedOldProfile();
    const db = open(path);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const scans: Array<{ sql: string; locked: boolean }> = [];
    const prepare = db.prepare.bind(db);
    vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
      const statement = prepare(sql);
      if (/FROM chat_(context_items|tool_calls) t\b/.test(sql)) {
        const all = statement.all.bind(statement);
        const get = statement.get.bind(statement);
        statement.all = ((...args: unknown[]) => {
          scans.push({ sql, locked: db.inTransaction });
          return all(...args);
        }) as typeof statement.all;
        statement.get = ((...args: unknown[]) => {
          scans.push({ sql, locked: db.inTransaction });
          return get(...args);
        }) as typeof statement.get;
      }
      return statement;
    }) as typeof db.prepare);
    try {
      refuseOrphanAssociation(db);
      runAll(db);
      expect(sourceVersionBackfillStatus(db)).toMatchObject({ complete: true, skipped: 1 });
      expect(scans.some((s) => !s.locked)).toBe(true);
      // Under the lock a chat table is only re-read by the rowids chosen before it; it is never walked or counted.
      expect(scans.filter((s) => s.locked && !/rowid IN/.test(s.sql))).toEqual([]);
    } finally {
      db.close();
    }
  });

  /** Opens the seeded profile with gmail reads failing `times` times with `code`, then reading normally. */
  const failingReads = (code: string, times: number) => {
    const seed = seedOldProfile();
    const db = open(path);
    const readStored = RETRIEVAL_REPOSITORIES.gmail.readStored;
    let left = times;
    vi.spyOn(RETRIEVAL_REPOSITORIES.gmail, 'readStored').mockImplementation((d, record) => {
      if (record.id === seed.ids.cur && left-- > 0) throw new Database.SqliteError(`failed ${code}`, code);
      return readStored.call(RETRIEVAL_REPOSITORIES.gmail, d, record);
    });
    const sleeps: number[] = [];
    const sleep = async (ms: number): Promise<void> => {
      sleeps.push(ms);
    };
    return { seed, db, sleeps, sleep };
  };

  it('retries a page that met a transient lock, with backoff', async () => {
    const { seed, db, sleeps, sleep } = failingReads('SQLITE_BUSY', 2);
    try {
      const page = await backfillSourceVersionsPageRetrying(db, 50, { sleep });
      expect(page.processed).toBeGreaterThan(0);
      expect(sleeps).toEqual(BACKFILL_RETRY_DELAYS_MS.slice(0, 2));
      expect(
        count(db, 'SELECT 1 FROM source_record_versions WHERE record_id=? AND value_json IS NOT NULL', seed.ids.cur),
      ).toBe(1);
    } finally {
      db.close();
    }
  });

  it('fails a page still locked after every delay, and a non-transient database failure at once', async () => {
    const locked = failingReads('SQLITE_LOCKED_SHAREDCACHE', Number.POSITIVE_INFINITY);
    try {
      await expect(backfillSourceVersionsPageRetrying(locked.db, 50, { sleep: locked.sleep })).rejects.toMatchObject({
        code: 'SQLITE_LOCKED_SHAREDCACHE',
      });
      expect(locked.sleeps).toEqual([...BACKFILL_RETRY_DELAYS_MS]);
      // Nothing of the page was kept: the next launch resumes from the same cursor.
      expect(sourceVersionBackfillStatus(locked.db)).toMatchObject({ phase: 'records', examined: 0 });
    } finally {
      locked.db.close();
    }
    path = join(dir, 'second.db');
    const io = failingReads('SQLITE_IOERR', Number.POSITIVE_INFINITY);
    try {
      await expect(backfillSourceVersionsPageRetrying(io.db, 50, { sleep: io.sleep })).rejects.toMatchObject({
        code: 'SQLITE_IOERR',
      });
      expect(io.sleeps).toEqual([]);
    } finally {
      io.db.close();
    }
  });

  it('a note missing before the upgrade becomes searchable retained history once projection drains', async () => {
    const old = openAt(path, 78);
    const vault = oldAccount(old, 'obsidian');
    vault.deliver('note', 'held marmotword note');
    const id = vault.record('note').id;
    vault.send([
      {
        type: 'upsert',
        payload: { ...vault.payload('note'), removedAt: NOW - 9, removedReason: 'missing' } as SourcePayload,
      },
    ]);
    old.close();
    const db = open(path);
    try {
      // Before the upgrade the removed note is withdrawn from Search (all work queued at 078 drains first).
      expect(await freshSearchIds(db, 'marmotword')).not.toContain(id);
      runAll(db);
      expect(await freshSearchIds(db, 'marmotword')).toContain(id);
    } finally {
      db.close();
    }
  });
});
