/** Test-only helpers: real source records written through their repositories, and a fake embedder. */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from '../index';
import { SOURCE_KINDS, type SourceKind, type SourcePayload } from '../../source/contract';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { normalizeContent } from '../../shared/node/contentNormalization';
import { ensureSourceAccount, getSourceAccount, getSourceConnection } from '../source/sourceAccounts';
import { enqueueProjection } from '../source/sourceProjection';
import { putSourceRecord, type SourceRecord } from '../source/sourceRecords';
import type { OutlookMailFolderRef } from '../../source/payloads/outlook-mail';
import { RETRIEVAL_REPOSITORIES } from '../source/sourceRetrieval';
import { bindAppleNotesAccount } from '../apple/appleNotes';
import { loadSqliteVec } from '../../main/sqliteVecExtension';
import { EMBEDDING_MODELS } from '../../shared/web/embeddingModels';
import { initializeVecTables, VEC_DIMENSIONS } from './schema';
import { recordChatUnreadStart } from '../inbox/chatUnreadStarts';
import { ragIndexing, stepRagIndex } from './indexer';
import { reconcileVectors, stepEmbed, type ChunkEmbedder } from './embed';

export interface SeedOptions {
  accountKey?: string;
  /** An existing account of `source` to seed into, in place of the one `accountKey` names. */
  accountId?: string;
  /** An Outlook message's folder. */
  folder?: OutlookMailFolderRef;
  revision?: number;
  edit?: (payload: SourcePayload) => void;
}

/**
 * As activation does, an iMessage or WhatsApp account seeded here gets an unread start (chatUnreadStarts.ts), as if
 * connected at time 0: before every fixture message, so each incoming message reads unread until a choice says
 * otherwise. An account activated for real keeps its own start. Profiles opened before migration 081 have no table.
 */
function seedChatUnreadStart(db: Db, source: SourceKind, accountId: string): void {
  if (source !== 'imessage' && source !== 'whatsapp') return;
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chat_unread_starts'").get()) return;
  recordChatUnreadStart(db, accountId, 0);
}

/** Test-only: move an iMessage or WhatsApp account's unread start, which production never does. */
export function startChatUnreadAt(db: Db, accountId: string, startsAt: number): void {
  db.prepare(
    `INSERT INTO chat_unread_starts(account_id,starts_at,origin,recorded_at) VALUES(?,?,'connect',?)
    ON CONFLICT(account_id) DO UPDATE SET starts_at=excluded.starts_at`,
  ).run(accountId, startsAt, startsAt);
}

/** One live record of `source`, keyed `${source}:${key}`, queued for projection; a second call with a new revision edits it. */
export function seedRecord(db: Db, source: SourceKind, key: string, options: SeedOptions = {}): SourceRecord {
  const payload = fixturePayload(key, source);
  // An Obsidian note names its account (the vault), and the repository holds it to that.
  const account =
    options.accountId !== undefined
      ? getSourceAccount(db, options.accountId)
      : ensureSourceAccount(
          db,
          source,
          options.accountKey ?? (payload.source === 'obsidian' ? payload.accountKey : source),
        );
  if (payload.source === 'obsidian' && options.accountKey !== undefined) payload.accountKey = options.accountKey;
  if (payload.source === 'outlook-mail' && options.folder !== undefined) payload.folder = { ...options.folder };
  options.edit?.(payload);
  const record: SourceRecord = {
    id: `${source}:${key}`,
    account_id: account.id,
    native_key: payload.nativeKey,
    kind: source,
    revision: options.revision ?? 1,
    input_hash: '',
    payload_hash: '',
    normalization_version: 1,
    state: 'live',
  };
  db.transaction(() => {
    seedChatUnreadStart(db, source, account.id);
    if (payload.source === 'apple-notes') {
      db.prepare(
        "INSERT OR IGNORE INTO apple_notes_stores(epoch,path,device,inode,active) VALUES(?,'/fixture','1','1',1)",
      ).run(payload.storeEpoch);
      bindAppleNotesAccount(db, account.id, payload.storeEpoch, payload.accountKey);
    }
    putSourceRecord(db, record);
    RETRIEVAL_REPOSITORIES[source].write(db, record, { payload, normalized: normalizeContent(payload) });
    // As source ingestion does: every write queues work for every projection target.
    enqueueProjection(db, record, getSourceConnection(db, account.id).generation);
  })();
  return record;
}

/**
 * One record per supported source kind this profile knows: a profile opened
 * at an older schema (migration tests) has no row for a kind added later.
 */
export function seedAllSources(db: Db): SourceRecord[] {
  const known = new Set(
    (db.prepare('SELECT source FROM source_kinds').all() as Array<{ source: string }>).map((r) => r.source),
  );
  return SOURCE_KINDS.filter((source) => known.has(source)).map((source) => seedRecord(db, source, 'seed'));
}

export const UPSTREAM_FIXTURES = join(__dirname, '__fixtures__');

/** The seven upstream fixture documents as Apple Notes, titled by their first heading like upstream. */
export function seedUpstreamFixtures(db: Db): Map<string, string> {
  const ids = new Map<string, string>();
  for (const file of readdirSync(UPSTREAM_FIXTURES)
    .filter((f) => f.endsWith('.md'))
    .sort()) {
    const text = readFileSync(join(UPSTREAM_FIXTURES, file), 'utf8');
    const heading = /^#{1,6}\s+(.+)$/m.exec(text)?.[1]?.trim() ?? file;
    const record = seedRecord(db, 'apple-notes', file.replace(/\.md$/, ''), {
      edit: (p) => {
        p.title = heading;
        p.body = text;
      },
    });
    ids.set(record.id, file);
  }
  return ids;
}

/** upstream: tests/conftest.py `fake_vec` — deterministic bag of words, same words give nearby vectors. */
export function fakeVec(text: string, dim = VEC_DIMENSIONS): Float32Array {
  const vec = new Float64Array(dim);
  for (const word of text.toLowerCase().split(/\s+/).filter(Boolean)) {
    const h = BigInt('0x' + createHash('md5').update(word, 'utf8').digest('hex'));
    vec[Number(h % BigInt(dim))]! += 1;
  }
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
  return Float32Array.from(vec, (v) => v / norm);
}

export const fakeEmbedder = (): ChunkEmbedder & { calls: number } => {
  const embedder = {
    calls: 0,
    async embed(_id: unknown, inputs: readonly string[]) {
      embedder.calls++;
      return inputs.map((t) => fakeVec(t));
    },
  };
  return embedder;
};

/** Loads sqlite-vec and creates rag_vec, as the retrieval worker does at start. */
export function withVec(db: Db): Db {
  loadSqliteVec(db);
  initializeVecTables(db);
  return db;
}

/** Marks Nomic enabled without the network verification main performs. */
export function enableNomic(db: Db): void {
  db.prepare(
    "UPDATE rag_model_state SET active_model='nomic-embed-text-v1.5',artifact_digest=?,enabled=1,generation=generation+1 WHERE singleton=1",
  ).run(EMBEDDING_MODELS['nomic-embed-text-v1.5'].manifestSha256);
}

/** Runs indexing (and embedding, given an embedder) until nothing is left. */
export async function indexAll(db: Db, embedder?: ChunkEmbedder): Promise<void> {
  for (let i = 0; i < 200 && ragIndexing(db); i++) await stepRagIndex(db);
  if (!embedder) return;
  reconcileVectors(db);
  while ((await stepEmbed(db, embedder)) > 0) {
    /* drain */
  }
}
