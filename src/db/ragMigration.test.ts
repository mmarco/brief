import { expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { applyMigrations, MIGRATIONS } from './index';
import { seedAllSources } from './rag/testing';

const derived = (name: string): boolean =>
  /^(search_|semantic_|rag_)/.test(name) ||
  name === 'source_projection_work' ||
  name === 'source_projection_targets' ||
  name === 'sqlite_sequence' ||
  name === 'schema_migrations';

it('030 drops only derived search state, keeps every source, Contact and chat row, and retires Qwen', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys=ON');
    applyMigrations(
      db,
      MIGRATIONS.filter((m) => m.version <= 29),
    );
    const records = seedAllSources(db);
    const gmail = records.find((r) => r.kind === 'gmail')!;
    db.prepare(
      `INSERT INTO search_documents(record_id,account_id,source,revision,metadata_epoch,index_generation,recipe,timestamp,context,body_status,title,body,preview,participants,metadata,cjk)
      VALUES(?,?,'gmail',1,0,1,'keyword-v2',1,'work','ok','t','b','p','x','m','')`,
    ).run(gmail.id, gmail.account_id);
    db.prepare(
      "INSERT INTO search_identifiers(record_id,ordinal,role,kind,value) VALUES(?,0,'sender','email','a@example.test')",
    ).run(gmail.id);
    db.prepare(
      `INSERT INTO semantic_records(record_id,account_id,revision,connection_generation,metadata_epoch,index_generation,semantic_generation,recipe,artifact_digest,input_hash,chunk_count,timestamp)
      VALUES(?,?,1,1,0,1,1,'qwen','d','h',1,1)`,
    ).run(gmail.id, gmail.account_id);
    db.prepare(
      "INSERT INTO semantic_chunks(record_id,ordinal,field,start_offset,end_offset,text_hash,vector,dimensions) VALUES(?,0,'body',0,1,'h',?,4096)",
    ).run(gmail.id, Buffer.alloc(4096 * 4));
    db.prepare(
      "UPDATE semantic_state SET active_model='qwen3-embedding-8b',artifact_digest='qwen-digest',enabled=1 WHERE singleton=1",
    ).run();
    db.prepare(
      "INSERT INTO source_projection_targets(id,recipe) VALUES('sqlite-retrieval','keyword-v2'),('sqlite-semantic','qwen'),('canonical-contacts','contacts-v1')",
    ).run();
    db.prepare(
      "INSERT INTO source_projection_work(id,record_id,revision,action,connection_generation,target_id,index_generation,recipe) VALUES('w1',?,1,'upsert',1,'sqlite-retrieval',1,'keyword-v2'),('w2',?,1,'upsert',1,'canonical-contacts',1,'contacts-v1')",
    ).run(gmail.id, gmail.id);
    db.prepare("INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('c1','Anna',1,1)").run();
    const card = records.find((r) => r.kind === 'apple-contacts')!;
    db.prepare(
      "INSERT INTO contact_source_cards(record_id,account_id,source,contact_id,projected_name,source_revision,connection_generation,updated_at) VALUES(?,?,'apple-contacts','c1','Anna',1,1,1)",
    ).run(card.id, card.account_id);
    db.prepare("INSERT INTO chats(id,title,created_at,last_active_at) VALUES('chat1','Saved',1,1)").run();

    const kept = (
      db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as {
        name: string;
      }[]
    )
      .map((r) => r.name)
      .filter((name) => !derived(name) && !/_(data|idx|content|docsize|config)$/.test(name));
    const before = Object.fromEntries(kept.map((t) => [t, db.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all()]));

    expect(
      applyMigrations(
        db,
        MIGRATIONS.filter((m) => m.version <= 30),
      ),
    ).toEqual([30]);

    for (const t of kept) expect(db.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all(), t).toEqual(before[t]);
    const leftovers = (
      db.prepare("SELECT type,name FROM sqlite_master WHERE name LIKE 'search%' OR name LIKE 'semantic%'").all() as {
        name: string;
      }[]
    ).map((r) => r.name);
    expect(leftovers).toEqual([]);
    expect(db.prepare('SELECT active_model,artifact_digest,enabled,vector_digest FROM rag_model_state').get()).toEqual({
      active_model: null,
      artifact_digest: null,
      enabled: 0,
      vector_digest: null,
    });
    expect(db.prepare('SELECT id FROM source_projection_targets ORDER BY id').all()).toEqual([
      { id: 'canonical-contacts' },
    ]);
    expect(db.prepare('SELECT id FROM source_projection_work').all()).toEqual([{ id: 'w2' }]);
    // Only the Contacts projection's own work remains in the Settings backlog.
    // (Counted directly: today's listSourceSyncSnapshots reads tables later migrations add.)
    expect(
      db
        .prepare(
          "SELECT count(*) n FROM source_projection_work w JOIN source_records r ON r.id=w.record_id WHERE w.state='pending'",
        )
        .get(),
    ).toEqual({ n: 1 });
    expect(db.prepare('SELECT count(*) n FROM rag_account_state WHERE enumerated=0').get()).toEqual({
      n: records.length,
    });

    const chat = db.prepare('SELECT chat_guid,account_id FROM imessage_chats LIMIT 1').get() as
      { chat_guid: string; account_id: string } | undefined;
    expect(chat).toBeDefined();
    db.prepare("UPDATE rag_account_state SET enumerated=1,after_id='z'").run();
    db.prepare("UPDATE imessage_chats SET display_name='Renamed chat' WHERE chat_guid=?").run(chat!.chat_guid);
    expect(
      db
        .prepare('SELECT metadata_epoch,enumerated,after_id FROM rag_account_state WHERE account_id=?')
        .get(chat!.account_id),
    ).toEqual({ metadata_epoch: 1, enumerated: 0, after_id: '' });
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});
