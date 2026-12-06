import { expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { applyMigrations, MIGRATIONS } from './index';

it('031 adds tool calls and copy provenance without changing a saved chat', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys=ON');
    applyMigrations(
      db,
      MIGRATIONS.filter((m) => m.version <= 30),
    );
    db.prepare(
      "INSERT INTO chats(id,title,created_at,last_active_at,head_message_id) VALUES('c1','Saved',1,2,'m2')",
    ).run();
    db.prepare(
      "INSERT INTO chat_messages(id,chat_id,parent_id,depth,role,content,status,created_at,updated_at) VALUES('m1','c1',NULL,1,'user','q','complete',1,1),('m2','c1','m1',2,'assistant','a {{cite:content:x}}','complete',2,2)",
    ).run();
    db.prepare(
      `INSERT INTO chat_context_items(id,chat_id,message_id,content_id,source,context,title,content_timestamp,entry_json,body_snapshot,origin,rank,included,attached_at)
      VALUES('i1','c1','m1','x','gmail','personal','T',1,'{}','whole body','retrieval',0,1,1)`,
    ).run();
    const tables = ['chats', 'chat_messages', 'chat_context_items'];
    const before = Object.fromEntries(tables.map((t) => [t, db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]));

    expect(
      applyMigrations(
        db,
        MIGRATIONS.filter((m) => m.version <= 31),
      ),
    ).toEqual([31]);

    expect(db.prepare('SELECT * FROM chats ORDER BY rowid').all()).toEqual(before.chats);
    // Old answers carry no notice.
    expect(db.prepare('SELECT * FROM chat_messages ORDER BY rowid').all()).toEqual(
      (before.chat_messages as object[]).map((row) => ({ ...row, notice: null })),
    );
    expect(() => db.prepare("UPDATE chat_messages SET notice='other'").run()).toThrow(/CHECK/);
    // Old copies read as whole, produced by no tool call.
    expect(db.prepare('SELECT * FROM chat_context_items').all()).toEqual(
      (before.chat_context_items as object[]).map((row) => ({ ...row, tool_call_id: null, sent_as: 'whole' })),
    );
    db.prepare(
      "INSERT INTO chat_tool_calls(id,chat_id,message_id,seq,name,arguments_json,status,started_at) VALUES('t1','c1','m2',0,'search','{}','running',3)",
    ).run();
    expect(() =>
      db
        .prepare(
          "INSERT INTO chat_tool_calls(id,chat_id,message_id,seq,name,arguments_json,status,started_at) VALUES('t2','c1','m2',0,'search','{}','ok',3)",
        )
        .run(),
    ).toThrow(/UNIQUE/);
    expect(() => db.prepare("UPDATE chat_context_items SET sent_as='partial'").run()).toThrow(/CHECK/);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name='rag_documents_timestamp'").get()).toEqual({
      name: 'rag_documents_timestamp',
    });
    // Deleting the chat is the one thing that removes its tool calls.
    db.prepare("DELETE FROM chats WHERE id='c1'").run();
    expect(db.prepare('SELECT count(*) n FROM chat_tool_calls').get()).toEqual({ n: 0 });
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});
