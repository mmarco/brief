import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { applyMigrations, MIGRATIONS, open } from './index';

describe('chat source reference migration', () => {
  it('starts fresh with independent reference fields and no enabled sources', () => {
    const db = open(':memory:');
    try {
      expect(db.prepare('SELECT max(version) version FROM schema_migrations').get()).toEqual({
        version: Math.max(...MIGRATIONS.map((m) => m.version)),
      });
      expect(db.prepare('SELECT count(*) n FROM source_connections WHERE enabled=1').get()).toEqual({ n: 0 });
      expect(
        db.prepare("SELECT name FROM pragma_table_info('chat_context_items') WHERE name='source_record_id'").get(),
      ).toEqual({ name: 'source_record_id' });
    } finally {
      db.close();
    }
  });

  it('upgrades all historical chat branches without changing copies, cursors or model state', () => {
    const db = new Database(':memory:');
    try {
      db.pragma('foreign_keys=ON');
      applyMigrations(
        db,
        MIGRATIONS.filter((m) => m.version <= 22),
      );
      for (const id of ['mixed', 'ambiguous'])
        db.prepare(
          "INSERT INTO chats(id,title,created_at,last_active_at,routing_context) VALUES(?,?,1,1,'ambiguous')",
        ).run(id, id);
      for (const [id, chatId] of [
        ['head', 'mixed'],
        ['abandoned', 'mixed'],
        ['only', 'ambiguous'],
      ])
        db.prepare(
          "INSERT INTO chat_messages(id,chat_id,depth,role,content,status,created_at,updated_at) VALUES(?,?,0,'user','question','complete',1,1)",
        ).run(id, chatId);
      for (const [id, chatId, messageId, context, included] of [
        ['copy-a', 'mixed', 'head', 'ambiguous', 1],
        ['copy-p', 'mixed', 'abandoned', 'personal', 0],
        ['copy-only', 'ambiguous', 'only', 'ambiguous', 1],
      ] as const)
        db.prepare(
          `INSERT INTO chat_context_items
        (id,chat_id,message_id,content_id,source,context,content_timestamp,entry_json,body_snapshot,origin,included,attached_at)
        VALUES(?,?,? ,?,'gmail',?,1,'{}',?,'retrieval',?,1)`,
        ).run(id, chatId, messageId, id, context, `body:${id}`, included);
      db.prepare(
        "INSERT INTO source_accounts(id,source,account_key) VALUES('account','gmail','mail@example.test')",
      ).run();
      db.prepare(
        "INSERT INTO source_connections(account_id,connection_operation_id,enabled) VALUES('account','operation',1)",
      ).run();
      db.prepare(
        "INSERT INTO source_checkpoints(account_id,stream_id,checkpoint_json) VALUES('account','mail','{}')",
      ).run();
      db.prepare(
        "UPDATE semantic_state SET active_model='nomic-embed-text-v1.5',artifact_digest='digest',enabled=1 WHERE singleton=1",
      ).run();
      const before = db.prepare('SELECT id,body_snapshot,included FROM chat_context_items ORDER BY id').all();
      expect(
        applyMigrations(
          db,
          MIGRATIONS.filter((m) => m.version <= 31),
        ),
      ).toEqual([23, 24, 25, 26, 27, 28, 29, 30, 31]);
      expect(
        applyMigrations(
          db,
          MIGRATIONS.filter((m) => m.version <= 31),
        ),
      ).toEqual([]);
      expect(db.prepare('SELECT id,contains_personal FROM chats ORDER BY id').all()).toEqual([
        { id: 'ambiguous', contains_personal: 0 },
        { id: 'mixed', contains_personal: 1 },
      ]);
      expect(db.prepare('SELECT id,body_snapshot,included FROM chat_context_items ORDER BY id').all()).toEqual(before);
      expect(db.prepare('SELECT DISTINCT reference_kind FROM chat_context_items').all()).toEqual([
        { reference_kind: 'legacy-snapshot' },
      ]);
      expect(db.prepare('SELECT enabled FROM source_connections WHERE account_id=?').get('account')).toEqual({
        enabled: 1,
      });
      expect(db.prepare('SELECT checkpoint_json FROM source_checkpoints').get()).toEqual({ checkpoint_json: '{}' });
      expect(db.prepare('SELECT active_model,enabled FROM rag_model_state').get()).toEqual({
        active_model: 'nomic-embed-text-v1.5',
        enabled: 1,
      });
    } finally {
      db.close();
    }
  });
});
