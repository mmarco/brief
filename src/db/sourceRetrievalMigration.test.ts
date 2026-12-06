import { it, expect } from 'vitest';
import { open } from './index';
import { ensureSourceAccount, setSourceEnabled } from './source/sourceAccounts';
import { putSourceRecord } from './source/sourceRecords';
// basic-rag-search (migration 030) replaced search_account_coverage with rag_account_state.
it('initializes unenumerated search state and re-enumerates on a direct generation write without changing records', () => {
  const db = open(':memory:');
  try {
    const a = ensureSourceAccount(db, 'apple-contacts', 'local');
    expect(db.prepare('SELECT generation,enumerated FROM rag_account_state').get()).toEqual({
      generation: 0,
      enumerated: 0,
    });
    db.prepare("UPDATE rag_account_state SET enumerated=1,after_id='done'").run();
    setSourceEnabled(db, a.id, true);
    expect(db.prepare('SELECT generation,enumerated,after_id FROM rag_account_state').get()).toEqual({
      generation: 1,
      enumerated: 0,
      after_id: '',
    });
    db.prepare('UPDATE source_connections SET generation=generation+1 WHERE account_id=?').run(a.id);
    expect(db.prepare('SELECT generation FROM rag_account_state').get()).toEqual({ generation: 2 });
  } finally {
    db.close();
  }
});
it('cascades physical source deletion through the search document, chunks and FTS without a replay job', () => {
  const db = open(':memory:');
  try {
    const a = ensureSourceAccount(db, 'apple-contacts', 'local');
    putSourceRecord(db, {
      id: 'card',
      account_id: a.id,
      native_key: 'native',
      kind: 'apple-contacts',
      revision: 1,
      input_hash: '',
      payload_hash: '',
      normalization_version: 1,
      state: 'live',
    });
    db.prepare(
      "INSERT INTO rag_documents(record_id,account_id,kind,revision,title,text_hash,timestamp,context,body_status,indexed_at) VALUES(?,?,'apple-contacts',1,'Needle','h',NULL,'personal','ok',1)",
    ).run('card', a.id);
    db.prepare("INSERT INTO rag_chunks(record_id,seq,text) VALUES('card',0,'Needle +15555550100')").run();
    expect(db.prepare("SELECT count(*) n FROM rag_fts WHERE rag_fts MATCH 'needle*'").get()).toEqual({ n: 1 });
    db.prepare('DELETE FROM source_records WHERE id=?').run('card');
    expect(db.prepare("SELECT count(*) n FROM rag_fts WHERE rag_fts MATCH 'needle*'").get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT count(*) n FROM rag_chunks').get()).toEqual({ n: 0 });
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});
it('upgrades a populated version-20 database without changing authoritative state', async () => {
  const { default: Database } = await import('better-sqlite3');
  const { MIGRATIONS, applyMigrations } = await import('./index');
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys=ON');
    applyMigrations(
      db,
      MIGRATIONS.filter((m) => m.version <= 20),
    );
    const a = ensureSourceAccount(db, 'apple-contacts', 'local');
    setSourceEnabled(db, a.id, true);
    putSourceRecord(db, {
      id: 'card',
      account_id: a.id,
      native_key: 'native',
      kind: 'apple-contacts',
      revision: 1,
      input_hash: '',
      payload_hash: '',
      normalization_version: 1,
      state: 'live',
    });
    db.prepare("INSERT INTO source_checkpoints VALUES(?,'cards','{}')").run(a.id);
    db.prepare("INSERT INTO chats(id,title,created_at,last_active_at) VALUES('saved','Saved',1,1)").run();
    const tables = ['source_accounts', 'source_connections', 'source_records', 'source_checkpoints', 'chats'];
    const before = tables.map((t) => db.prepare(`SELECT * FROM ${t}`).all());
    db.transaction(() => db.exec(MIGRATIONS.find((m) => m.version === 21)!.sql))();
    expect(tables.map((t) => db.prepare(`SELECT * FROM ${t}`).all())).toEqual(before);
    expect(db.prepare('SELECT generation,enumerated FROM search_account_coverage').get()).toEqual({
      generation: 1,
      enumerated: 0,
    });
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});
