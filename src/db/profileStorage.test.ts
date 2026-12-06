/** reclaim-profile-storage: facts, the compaction decision, and the three operations, on temp files. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { WAL_SIZE_LIMIT_BYTES, open, type Db } from './index';
import {
  COMPACT_MIN_BYTES,
  ROUTINE_MAX_FREE_BYTES,
  compactProfile,
  compactionDecision,
  estimatedReclaimableBytes,
  maintainStorage,
  needsReclaim,
  pruneAllReceipts,
  reclaimStep,
  storageFacts,
  truncateWal,
  type StorageFacts,
} from './profileStorage';
import {
  beginSourceOperation,
  ensureSourceAccount,
  getSourceConnection,
  setSourceEnabled,
} from './source/sourceAccounts';
import { seedRecord } from './rag/testing';

let dir: string, db: Db | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-storage-'));
});
afterEach(() => {
  db?.close();
  db = undefined;
  rmSync(dir, { recursive: true, force: true });
});

/** A profile as an older build left it: created in auto_vacuum none, then migrated. */
function legacyProfile(): Db {
  const path = join(dir, 'brief.db');
  const raw = new Database(path);
  raw.pragma('auto_vacuum = NONE');
  raw.exec('CREATE TABLE made_by_an_older_build(x)');
  raw.close();
  return open(path);
}

/** Fill then empty a table, leaving about `megabytes` of free pages. */
function freeSpace(at: Db, megabytes: number): void {
  at.exec('CREATE TABLE IF NOT EXISTS filler(x)');
  const insert = at.prepare('INSERT INTO filler VALUES(?)');
  const chunk = 'x'.repeat(1024 * 1024);
  at.transaction(() => {
    for (let i = 0; i < megabytes; i++) insert.run(chunk);
  })();
  at.exec('DELETE FROM filler');
}

const facts = (over: Partial<StorageFacts>): StorageFacts => {
  const base = { pageSize: 4096, pageCount: 1_000_000, freePages: 0, mode: 'none' as const, ...over };
  return { ...base, bytes: base.pageCount * base.pageSize, freeBytes: base.freePages * base.pageSize };
};

describe('compactionDecision', () => {
  const pagesFor = (bytes: number): number => bytes / 4096;
  it('never rewrites a file that is already incremental', () => {
    expect(
      compactionDecision(
        facts({ mode: 'incremental', freePages: pagesFor(COMPACT_MIN_BYTES) * 4 }),
        Number.MAX_SAFE_INTEGER,
      ),
    ).toBe('not-needed');
  });
  it('skips a file with less than the minimum to reclaim, and compacts at exactly the minimum', () => {
    expect(compactionDecision(facts({ freePages: pagesFor(COMPACT_MIN_BYTES) - 1 }), Number.MAX_SAFE_INTEGER)).toBe(
      'skip-small',
    );
    expect(compactionDecision(facts({ freePages: pagesFor(COMPACT_MIN_BYTES) }), Number.MAX_SAFE_INTEGER)).toBe(
      'compact',
    );
  });
  it('needs free disk of twice the compacted size', () => {
    const f = facts({ freePages: pagesFor(COMPACT_MIN_BYTES) });
    const compacted = f.bytes - f.freeBytes;
    expect(compactionDecision(f, 2 * compacted - 1)).toBe('skip-disk');
    expect(compactionDecision(f, 2 * compacted)).toBe('compact');
  });
  it('takes a lower minimum when one is given', () => {
    expect(compactionDecision(facts({ freePages: 10 }), Number.MAX_SAFE_INTEGER, 10 * 4096)).toBe('compact');
  });
});

describe('needsReclaim', () => {
  it('is for incremental files holding more than the routine bound', () => {
    const over = ROUTINE_MAX_FREE_BYTES / 4096 + 1;
    expect(needsReclaim(facts({ mode: 'incremental', freePages: over }))).toBe(true);
    expect(needsReclaim(facts({ mode: 'incremental', freePages: over - 1 }))).toBe(false);
    expect(needsReclaim(facts({ mode: 'none', freePages: over }))).toBe(false);
  });
});

describe('compactProfile', () => {
  it('shrinks a legacy file, leaves it incremental with no free pages and an empty write-ahead log', () => {
    db = legacyProfile();
    freeSpace(db, 24);
    const before = storageFacts(db);
    expect(before.mode).toBe('none');
    expect(before.freeBytes).toBeGreaterThan(20 * 1024 * 1024);

    const { facts: after, walRetained } = compactProfile(db);

    expect(walRetained).toBe(false);
    expect(after.mode).toBe('incremental');
    expect(after.freePages).toBe(0);
    expect(after.bytes).toBeLessThan(before.bytes - 20 * 1024 * 1024);
    expect(statSync(join(dir, 'brief.db')).size).toBe(after.bytes);
    expect(statSync(join(dir, 'brief.db-wal')).size).toBe(0);
    expect(db.prepare('SELECT max(version) v FROM schema_migrations').get()).toEqual(
      open(':memory:').prepare('SELECT max(version) v FROM schema_migrations').get(),
    );
  });

  // chat_messages and chat_context_items have no integer primary key, and
  // src/db/ask/chats.ts orders siblings by (created_at, rowid) and a turn's
  // sources by (attached_at, rowid). VACUUM may renumber such row ids; the
  // order they give must survive it.
  it('keeps the row-id order the chat queries rely on, and chunk ids', () => {
    db = legacyProfile();
    db.prepare("INSERT INTO chats(id,title,created_at,last_active_at) VALUES('c','t',1,1)").run();
    const message = db.prepare(
      "INSERT INTO chat_messages(id,chat_id,parent_id,depth,role,content,status,created_at,updated_at) VALUES(?,'c',?,?,'assistant','','complete',5,5)",
    );
    message.run('root', null, 0);
    // Ids chosen so that primary-key order differs from insertion order.
    const siblings = ['m9', 'm2', 'm7', 'm1', 'm8', 'm3', 'm6', 'm4', 'm5'];
    for (const id of siblings) message.run(id, 'root', 1);
    const item = db.prepare(
      "INSERT INTO chat_context_items(id,chat_id,message_id,content_id,source,context,content_timestamp,entry_json,body_snapshot,origin,attached_at) VALUES(?,'c','root',?,'gmail','work',1,'{}','','retrieval',7)",
    );
    const items = ['i5', 'i1', 'i4', 'i2', 'i3', 'i9', 'i6'];
    for (const id of items) item.run(id, `content-${id}`);
    // Gaps, so the stored row ids are not already 1..n.
    db.prepare("DELETE FROM chat_messages WHERE id IN ('m7','m3')").run();
    db.prepare("DELETE FROM chat_context_items WHERE id IN ('i4','i9')").run();
    const chunk = db.prepare("INSERT INTO rag_chunks(record_id,seq,text) VALUES(?,?,'text')");
    const record = seedChunkRecord(db);
    for (let seq = 0; seq < 6; seq++) chunk.run(record, seq);
    db.prepare('DELETE FROM rag_chunks WHERE seq IN (1,3)').run();
    freeSpace(db, 4);

    const siblingOrder =
      "SELECT id FROM chat_messages WHERE chat_id='c' AND parent_id IS 'root' ORDER BY created_at,rowid";
    const itemOrder = "SELECT id FROM chat_context_items WHERE message_id='root' ORDER BY attached_at ASC, rowid ASC";
    const chunkIds = 'SELECT id,seq FROM rag_chunks ORDER BY seq';
    const before = {
      siblings: db.prepare(siblingOrder).all(),
      items: db.prepare(itemOrder).all(),
      chunks: db.prepare(chunkIds).all(),
    };
    expect(before.siblings.map((r) => (r as { id: string }).id)).toEqual(['m9', 'm2', 'm1', 'm8', 'm6', 'm4', 'm5']);

    compactProfile(db);

    expect(db.prepare(siblingOrder).all()).toEqual(before.siblings);
    expect(db.prepare(itemOrder).all()).toEqual(before.items);
    expect(db.prepare(chunkIds).all()).toEqual(before.chunks);
  });
});

/** The parent rows a rag chunk needs; returns the record id. */
function seedChunkRecord(at: Db): string {
  const record = seedRecord(at, 'gmail', 'chunks');
  at.prepare(
    "INSERT INTO rag_documents(record_id,account_id,kind,revision,title,text_hash,timestamp,context,body_status,indexed_at) VALUES(?,?,'gmail',1,'t','h',1,'work','ok',1)",
  ).run(record.id, record.account_id);
  return record.id;
}

describe('a new profile', () => {
  it('starts in incremental mode, and an existing legacy file is left as it was', () => {
    db = open(join(dir, 'brief.db'));
    expect(storageFacts(db).mode).toBe('incremental');
    db.close();
    db = open(join(dir, 'brief.db'));
    expect(storageFacts(db).mode).toBe('incremental');
    db.close();
    rmSync(join(dir, 'brief.db'));
    db = legacyProfile();
    expect(storageFacts(db).mode).toBe('none');
  });

  it('treats a zero-byte file as new, and sets the write-ahead log size limit', () => {
    writeFileSync(join(dir, 'brief.db'), '');
    db = open(join(dir, 'brief.db'));
    expect(storageFacts(db).mode).toBe('incremental');
    expect(db.pragma('journal_size_limit', { simple: true })).toBe(WAL_SIZE_LIMIT_BYTES);
  });
});

describe('reclaimStep', () => {
  it('returns free pages of an incremental file in steps until under the routine bound', () => {
    db = open(join(dir, 'brief.db'));
    expect(storageFacts(db).mode).toBe('incremental');
    freeSpace(db, 48);
    db.pragma('wal_checkpoint(TRUNCATE)');
    let now = storageFacts(db);
    expect(needsReclaim(now)).toBe(true);
    const start = now.bytes;
    let steps = 0;

    while (needsReclaim(now)) {
      now = reclaimStep(db);
      steps += 1;
    }

    expect(steps).toBeGreaterThan(1);
    expect(now.freeBytes).toBeLessThanOrEqual(ROUTINE_MAX_FREE_BYTES);
    expect(now.bytes).toBeLessThan(start);
  });
});

describe('pruneAllReceipts', () => {
  it("removes unreachable receipts of every account, a disabled one included, and keeps the current operation's", () => {
    db = open(':memory:');
    const live = ensureSourceAccount(db, 'gmail', 'live').id,
      off = ensureSourceAccount(db, 'gmail', 'off').id;
    const receipt = db.prepare("INSERT INTO source_batch_receipts VALUES(?,?,?,'d',?,'{}')");
    for (const id of [live, off]) {
      setSourceEnabled(db, id, true);
      beginSourceOperation(db, id, 's');
      for (let i = 0; i < 3; i++) receipt.run(id, 'an-earlier-operation', `old${i}`, i);
    }
    receipt.run(live, getSourceConnection(db, live).ingestion_operation_id, 'current', 0);
    setSourceEnabled(db, off, false);

    expect(pruneAllReceipts(db)).toBe(6);

    expect(db.prepare('SELECT account_id,batch_id FROM source_batch_receipts').all()).toEqual([
      { account_id: live, batch_id: 'current' },
    ]);
  });
});

describe('maintainStorage', () => {
  const seedStaleReceipts = (at: Db, n: number): void => {
    const id = ensureSourceAccount(at, 'gmail', 'receipts').id;
    setSourceEnabled(at, id, true);
    beginSourceOperation(at, id, 's');
    const receipt = at.prepare("INSERT INTO source_batch_receipts VALUES(?,'an-earlier-operation',?,'d',?,'{}')");
    at.transaction(() => {
      for (let i = 0; i < n; i++) receipt.run(id, `old${i}`, i);
    })();
  };

  it('compact: prunes, rewrites a legacy file that qualifies, and reports before and after', async () => {
    db = legacyProfile();
    seedStaleReceipts(db, 50);
    freeSpace(db, 8);

    const result = await maintainStorage(db, {
      mode: 'compact',
      freeDiskBytes: Number.MAX_SAFE_INTEGER,
      minBytes: 4 * 1024 * 1024,
    });

    expect(result).toMatchObject({ mode: 'compact', outcome: 'compacted', pruned: 50 });
    expect(result.before.mode).toBe('none');
    expect(result.after).toMatchObject({ mode: 'incremental', freePages: 0 });
    expect(result.after.bytes).toBeLessThan(result.before.bytes);
  });

  it('compact: skips, still pruning, when there is too little to reclaim or too little disk', async () => {
    db = legacyProfile();
    seedStaleReceipts(db, 5);
    expect(await maintainStorage(db, { mode: 'compact', freeDiskBytes: Number.MAX_SAFE_INTEGER })).toMatchObject({
      outcome: 'skip-small',
      pruned: 5,
    });
    freeSpace(db, 8);
    expect(await maintainStorage(db, { mode: 'compact', freeDiskBytes: 1, minBytes: 4 * 1024 * 1024 })).toMatchObject({
      outcome: 'skip-disk',
      pruned: 0,
    });
    expect(storageFacts(db).mode).toBe('none');
  });

  it('compact: never rewrites an incremental file', async () => {
    db = open(join(dir, 'brief.db'));
    freeSpace(db, 8);
    expect(
      await maintainStorage(db, { mode: 'compact', freeDiskBytes: Number.MAX_SAFE_INTEGER, minBytes: 1 }),
    ).toMatchObject({ outcome: 'not-needed' });
  });

  it('compact: a file another connection is writing replies busy and is left as it was', async () => {
    db = legacyProfile();
    freeSpace(db, 8);
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.pragma('busy_timeout = 50');
    const size = statSync(join(dir, 'brief.db')).size;
    const other = new Database(join(dir, 'brief.db'));
    other.exec('BEGIN IMMEDIATE; CREATE TABLE held(x)');
    try {
      const result = await maintainStorage(db, {
        mode: 'compact',
        freeDiskBytes: Number.MAX_SAFE_INTEGER,
        minBytes: 1,
      });
      expect(result.outcome).toBe('busy');
    } finally {
      other.exec('ROLLBACK');
      other.close();
    }
    expect(statSync(join(dir, 'brief.db')).size).toBe(size);
    expect(storageFacts(db).mode).toBe('none');
  });

  it('routine: prunes and returns free pages in steps, pausing between them', async () => {
    db = open(join(dir, 'brief.db'));
    seedStaleReceipts(db, 20);
    freeSpace(db, 48);
    let pauses = 0;

    const result = await maintainStorage(db, {
      mode: 'routine',
      pause: async () => {
        pauses += 1;
      },
    });

    expect(result).toMatchObject({ mode: 'routine', outcome: 'reclaimed', pruned: 20 });
    expect(result.after.freeBytes).toBeLessThanOrEqual(ROUTINE_MAX_FREE_BYTES);
    expect(pauses).toBeGreaterThan(1);
  });

  it('routine: only prunes a file that is not incremental, and stops when aborted', async () => {
    db = legacyProfile();
    seedStaleReceipts(db, 3);
    freeSpace(db, 48);
    expect(await maintainStorage(db, { mode: 'routine' })).toMatchObject({ outcome: 'not-needed', pruned: 3 });
    db.close();
    rmSync(join(dir, 'brief.db'));
    rmSync(join(dir, 'brief.db-wal'), { force: true });
    rmSync(join(dir, 'brief.db-shm'), { force: true });
    db = open(join(dir, 'brief.db'));
    freeSpace(db, 48);
    const abort = new AbortController();
    const result = await maintainStorage(db, {
      mode: 'routine',
      signal: abort.signal,
      pause: async () => {
        abort.abort();
      },
    });
    expect(result.outcome).toBe('reclaimed');
    expect(result.after.freeBytes).toBeGreaterThan(ROUTINE_MAX_FREE_BYTES);
  });

  // Value: protects=a write failure that is neither busy nor full replies 'failed' and never throws, so launch still opens Brief; fails_when=the catch rethrows or maps every code to busy; why_new=only the busy outcome is driven; seam=none
  it('a failed write is the outcome failed, never a throw, and leaves the file as it was', async () => {
    db = legacyProfile();
    seedStaleReceipts(db, 5);
    freeSpace(db, 8);
    db.close();
    db = undefined;
    const size = statSync(join(dir, 'brief.db')).size;
    const readOnly = new Database(join(dir, 'brief.db'), { readonly: true }) as unknown as Db;
    try {
      for (const mode of ['compact', 'routine'] as const) {
        const result = await maintainStorage(readOnly, { mode, freeDiskBytes: Number.MAX_SAFE_INTEGER, minBytes: 1 });
        expect(result).toMatchObject({ mode, outcome: 'failed', pruned: 0 });
        expect(result.after).toEqual(result.before);
      }
    } finally {
      readOnly.close();
    }
    expect(statSync(join(dir, 'brief.db')).size).toBe(size);
  });

  // Value: protects=the routine loop ends after one step on a file whose free pages do not drop, instead of holding the worker's thread forever; fails_when=the no-progress break is removed or compares the wrong way; why_new=every routine test uses a file that shrinks, so the guard never ran; seam=a Db whose pragmas report a file that never shrinks
  it('routine: stops after one step when a step frees nothing', async () => {
    db = open(join(dir, 'brief.db'));
    let steps = 0,
      pauses = 0;
    const real = db;
    const stuck = new Proxy(real, {
      get: (target, key) =>
        key === 'pragma'
          ? (sql: string, options?: { simple?: boolean }) => {
              if (sql.startsWith('incremental_vacuum')) {
                steps += 1;
                return [];
              }
              if (sql === 'freelist_count') return 100_000;
              return (target.pragma as (sql: string, options?: { simple?: boolean }) => unknown)(sql, options);
            }
          : Reflect.get(target, key),
    }) as Db;
    const result = await maintainStorage(stuck, {
      mode: 'routine',
      pause: async () => {
        pauses += 1;
      },
    });
    expect(result.outcome).toBe('reclaimed');
    expect(steps).toBe(1);
    expect(pauses).toBe(0);
  });

  // Value: protects=a full disk is reported as disk-space, which main logs apart from a plain failure; fails_when=SQLITE_FULL maps to failed or busy; why_new=only busy and failed are driven; seam=a Db whose VACUUM fails with SQLite's own full-disk code (the rewrite goes to a temp file, so max_page_count cannot trip it)
  it('compact: a full disk is the outcome disk-space, and the file is left as it was', async () => {
    db = legacyProfile();
    freeSpace(db, 8);
    db.pragma('wal_checkpoint(TRUNCATE)');
    const before = storageFacts(db);
    const real = db;
    const full = new Proxy(real, {
      get: (target, key) =>
        key === 'exec'
          ? (sql: string) => {
              if (sql === 'VACUUM') throw Object.assign(new Error('database or disk is full'), { code: 'SQLITE_FULL' });
              return target.exec(sql);
            }
          : Reflect.get(target, key),
    }) as Db;
    const result = await maintainStorage(full, {
      mode: 'compact',
      freeDiskBytes: Number.MAX_SAFE_INTEGER,
      minBytes: 1,
    });
    expect(result.outcome).toBe('disk-space');
    expect(storageFacts(db)).toMatchObject({ pageCount: before.pageCount });
  });

  // Value: protects=the launch estimate counts only receipts the prune would delete, so an interrupted first import never opens the updating window for a rewrite that then skips; fails_when=the estimate counts every receipt; why_new=the first version counted the whole table; seam=receipts under the account's current active operation
  // Value: protects=a routine prune on a profile still in mode none gives the log's pages back instead of carrying hundreds of MB for the session; fails_when=the checkpoint after the prune is dropped; why_new=the adversarial review found the WAL growth; seam=the -wal file's size on disk
  it('routine: empties the write-ahead log after pruning a profile that stays in mode none', async () => {
    db = legacyProfile();
    seedStaleReceipts(db, 20_000);
    db.pragma('wal_checkpoint(TRUNCATE)');
    const result = await maintainStorage(db, { mode: 'routine' });
    expect(result).toMatchObject({ outcome: 'not-needed', pruned: 20_000 });
    expect(statSync(join(dir, 'brief.db-wal')).size).toBe(0);
  });

  // Value: protects=a reader holding a snapshot during the rewrite is reported (walRetained), never claimed as space returned; fails_when=the checkpoint's busy result is ignored; why_new=the adversarial review found the ignored result; seam=a second connection inside an open read transaction
  it('compact: reports the write-ahead log retained when a reader holds a snapshot through the rewrite', async () => {
    db = legacyProfile();
    freeSpace(db, 8);
    db.pragma('wal_checkpoint(TRUNCATE)');
    const reader = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      reader.prepare('BEGIN').run();
      reader.prepare('SELECT count(*) FROM filler').get();
      const result = await maintainStorage(db, {
        mode: 'compact',
        freeDiskBytes: Number.MAX_SAFE_INTEGER,
        minBytes: 1,
      });
      expect(result).toMatchObject({ outcome: 'compacted', walRetained: true });
      expect(result.after.mode).toBe('incremental');
    } finally {
      reader.close();
    }
  });

  // Value: protects=a routine checkpoint never waits on another connection (main's writes would stall behind a waiting TRUNCATE) and leaves busy_timeout as it found it; fails_when=the 'now' mode waits, or the timeout is restored wrong; why_new=the final review pass asked for it; seam=a second connection holding the write lock
  it('routine: a checkpoint takes one try without waiting while another connection writes, and restores busy_timeout', async () => {
    db = legacyProfile();
    freeSpace(db, 4);
    db.pragma('busy_timeout = 5000');
    const writer = new Database(join(dir, 'brief.db'));
    try {
      writer.prepare('BEGIN IMMEDIATE').run();
      writer.prepare('CREATE TABLE held(x)').run();
      const started = Date.now();
      expect(truncateWal(db)).toBe(false);
      expect(Date.now() - started).toBeLessThan(2000); // never the 5 s wait a busy handler would take
      expect(db.pragma('busy_timeout', { simple: true })).toBe(5000);
    } finally {
      writer.close();
    }
    expect(truncateWal(db)).toBe(true);
    expect(db.pragma('busy_timeout', { simple: true })).toBe(5000);
  });

  it('estimates what a compaction would reclaim from free pages and the receipts a prune would delete', () => {
    db = legacyProfile();
    // Receipts land in whatever free pages the profile has (a migration's table rebuild leaves some), so measure the receipt part apart from free space.
    const receiptPart = (): number => estimatedReclaimableBytes(db!) - storageFacts(db!).freeBytes;
    const base = receiptPart();
    seedStaleReceipts(db, 1000);
    expect(receiptPart() - base).toBeGreaterThanOrEqual(1000 * 600);
    const stale = estimatedReclaimableBytes(db);
    const id = ensureSourceAccount(db, 'gmail', 'receipts').id;
    const current = (
      db.prepare('SELECT ingestion_operation_id op FROM source_connections WHERE account_id=?').get(id) as {
        op: string;
      }
    ).op;
    const receipt = db.prepare("INSERT INTO source_batch_receipts VALUES(?,?,?,'d',?,'{}')");
    db.transaction(() => {
      for (let i = 0; i < 500; i++) receipt.run(id, current, `cur${i}`, i);
    })();
    expect(estimatedReclaimableBytes(db)).toBe(stale);
  });
});

// native-email-rendering D9: the routine expires email images no recently opened email uses; nothing else changes.
describe('maintainStorage — email images', () => {
  it('expires email images by last open and leaves source text and indexes alone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-email-images-routine-'));
    const db = open(join(dir, 'brief.db'));
    try {
      const record = seedRecord(db, 'gmail', 'email-images');
      const now = Date.UTC(2026, 10, 1);
      const bodyBefore = db.prepare('SELECT normalized_body b FROM gmail_messages WHERE record_id=?').get(record.id);
      db.prepare(
        "INSERT INTO email_image_cache(url_hash,relative_path,content_type,byte_count,fetched_at) VALUES('old','ol/old','image/png',1,0),('new','ne/new','image/png',1,0)",
      ).run();
      db.prepare("INSERT INTO email_image_uses(record_id,url_hash) VALUES(?,'old'),(?,'new')").run(
        record.id,
        record.id,
      );
      db.prepare('INSERT INTO email_record_opens(record_id,last_opened_at) VALUES(?,?)').run(
        record.id,
        now - 366 * 86_400_000,
      );
      const first = await maintainStorage(db, { mode: 'routine', now: () => now });
      expect(first.emailImagesExpired?.sort()).toEqual(['ne/new', 'ol/old']);
      expect(db.prepare('SELECT count(*) n FROM email_image_cache').get()).toEqual({ n: 0 });
      expect(db.prepare('SELECT normalized_body b FROM gmail_messages WHERE record_id=?').get(record.id)).toEqual(
        bodyBefore,
      );
      expect(db.prepare('SELECT count(*) n FROM email_record_opens').get()).toEqual({ n: 1 });
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
