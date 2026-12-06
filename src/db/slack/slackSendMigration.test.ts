import { expect, it } from 'vitest';
import { open } from '../index';

it('creates account-owned durable send tables without indexing attempts as source records', () => {
  const db = open(':memory:');
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[];
    expect(tables.map((t) => t.name)).toEqual(
      expect.arrayContaining(['chat_draft_slack_compositions', 'slack_send_attempts', 'slack_send_authorizations']),
    );
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(db.prepare('SELECT count(*) n FROM source_records').get()).toEqual({ n: 0 });
  } finally {
    db.close();
  }
});
