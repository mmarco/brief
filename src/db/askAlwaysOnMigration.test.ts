import { expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { applyMigrations, MIGRATIONS } from './index';
import { migrationsUpTo } from './testing/openAt';

const columns = (db: Database.Database, table: string) =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);

it('032 deletes chats from before tool-driven Ask, keeps later chats whole, and drops the review-only columns', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys=ON');
    applyMigrations(
      db,
      MIGRATIONS.filter((m) => m.version <= 31),
    );
    const toolAskAt = 1_000_000;
    db.prepare('UPDATE schema_migrations SET applied_at=? WHERE version=31').run(toolAskAt);
    const chat = (id: string, at: number) => {
      db.prepare(
        "INSERT INTO chats(id,title,created_at,last_active_at,head_message_id,routing_context,contains_personal) VALUES(?,?,?,?,?,'personal',1)",
      ).run(id, id, at, at, `${id}-a`);
      db.prepare(
        "INSERT INTO chat_messages(id,chat_id,parent_id,depth,role,content,status,created_at,updated_at) VALUES(?,?,NULL,0,'user','q','complete',?,?),(?,?,?,1,'assistant','a','complete',?,?)",
      ).run(`${id}-u`, id, at, at, `${id}-a`, id, `${id}-u`, at, at);
      db.prepare(
        `INSERT INTO chat_context_items(id,chat_id,message_id,content_id,source,context,content_timestamp,entry_json,body_snapshot,origin,rank,included,attached_at,reference_kind,source_account_id,source_record_id,source_revision,tool_call_id,sent_as)
        VALUES(?,?,?,?,'gmail','personal',1,'{}','copy','retrieval',0,1,?,'source','acct',?,1,NULL,'whole')`,
      ).run(`${id}-i`, id, `${id}-a`, `${id}:rec`, at, `${id}:rec`);
      db.prepare(
        "INSERT INTO chat_tool_calls(id,chat_id,message_id,seq,name,arguments_json,status,started_at) VALUES(?,?,?,0,'search','{}','ok',?)",
      ).run(`${id}-t`, id, `${id}-a`, at);
    };
    chat('review-1', toolAskAt - 5000);
    chat('review-2', toolAskAt - 1);
    chat('tool-1', toolAskAt);
    chat('tool-2', toolAskAt + 5000);

    // Stops at 034: this checks what 032 did, not the later legacy drop.
    expect(applyMigrations(db, migrationsUpTo(34))).toEqual([32, 33, 34]);

    expect(db.prepare('SELECT id FROM chats ORDER BY id').all()).toEqual([{ id: 'tool-1' }, { id: 'tool-2' }]);
    for (const table of ['chat_messages', 'chat_context_items', 'chat_tool_calls']) {
      expect(
        (db.prepare(`SELECT DISTINCT chat_id FROM ${table} ORDER BY chat_id`).all() as { chat_id: string }[]).map(
          (r) => r.chat_id,
        ),
        table,
      ).toEqual(['tool-1', 'tool-2']);
    }
    expect(db.prepare("SELECT body_snapshot FROM chat_context_items WHERE chat_id='tool-2'").get()).toEqual({
      body_snapshot: 'copy',
    });
    expect(columns(db, 'chats')).not.toContain('routing_context');
    expect(columns(db, 'chats')).not.toContain('contains_personal');
    expect(columns(db, 'chat_context_items')).not.toContain('included');
    expect(columns(db, 'chat_context_items')).not.toContain('rank');
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});

it('032 deletes nothing on a profile created with tool-driven Ask', () => {
  const db = new Database(':memory:');
  try {
    applyMigrations(
      db,
      MIGRATIONS.filter((m) => m.version <= 31),
    );
    const at = (db.prepare('SELECT applied_at FROM schema_migrations WHERE version=31').get() as { applied_at: number })
      .applied_at;
    db.prepare("INSERT INTO chats(id,title,created_at,last_active_at) VALUES('new','new',?,?)").run(at, at);
    applyMigrations(db, MIGRATIONS);
    expect(db.prepare('SELECT id FROM chats').all()).toEqual([{ id: 'new' }]);
  } finally {
    db.close();
  }
});
