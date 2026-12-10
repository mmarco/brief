import { expect, it } from 'vitest';
import { applyMigrations, MIGRATIONS } from './index';
import { openAt } from './testing/openAt';

it('adds optional mention and search scope metadata to a 100 profile', () => {
  const db = openAt(':memory:', 100);
  try {
    db.prepare(
      "INSERT INTO chat_favorites (id, target_key, kind, query, created_at) VALUES ('f', 'old', 'search', 'budget', 1)",
    ).run();
    expect(applyMigrations(db, MIGRATIONS)).toEqual([101, 102, 103, 104, 105, 106, 107, 108, 109]);
    expect(db.prepare("SELECT query, search_contact_id FROM chat_favorites WHERE id='f'").get()).toEqual({
      query: 'budget',
      search_contact_id: null,
    });
    expect(db.prepare('SELECT contact_mention FROM chat_messages').all()).toEqual([]);
    expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});
