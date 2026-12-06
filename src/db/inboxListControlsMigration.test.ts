/**
 * Migration 090 (harmonize-inbox-view-controls, D3) on owned temporary profiles: the Inbox navigation row gains the
 * Filters row's disclosure and the list's sort. Additive: ALTER TABLE only, foreign keys on, no precheck, stamped once.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMigrations, MIGRATIONS, open } from './index';
import { openAt } from './testing/openAt';

let dir: string, path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-inbox-list-controls-090-'));
  path = join(dir, 'brief.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('migration 090: inbox list controls', () => {
  it('is additive: no precheck, foreign keys on, stamped once', () => {
    const migration = MIGRATIONS.find((m) => m.version === 90);
    expect(migration).toMatchObject({ version: 90, name: '090_inbox_list_controls' });
    expect(migration).not.toHaveProperty('foreignKeysOff');
    expect(migration).not.toHaveProperty('precheck');
    const db = open(path);
    try {
      expect(db.prepare('SELECT count(*) n FROM schema_migrations WHERE version=90').get()).toEqual({ n: 1 });
      expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('keeps a saved choice and defaults the Filters row open and the sort to newest', () => {
    const old = openAt(path, 89);
    old
      .prepare(
        `INSERT INTO inbox_navigation_state(id,choice_json,filters_shown,updated_at) VALUES(1,'{"kind":"group","group":"email"}',0,5)
         ON CONFLICT(id) DO UPDATE SET choice_json=excluded.choice_json,filters_shown=0,updated_at=5`,
      )
      .run();
    old.close();
    const db = open(path);
    try {
      expect(
        db.prepare('SELECT choice_json,filters_shown,filters_row_shown,list_sort FROM inbox_navigation_state').all(),
      ).toEqual([
        {
          choice_json: '{"kind":"group","group":"email"}',
          filters_shown: 0,
          filters_row_shown: 1,
          list_sort: 'newest',
        },
      ]);
      expect(() => db.prepare('UPDATE inbox_navigation_state SET filters_row_shown=2').run()).toThrow(/CHECK/);
      expect(() => db.prepare("UPDATE inbox_navigation_state SET list_sort='relevance'").run()).toThrow(/CHECK/);
      db.prepare("UPDATE inbox_navigation_state SET filters_row_shown=0,list_sort='oldest'").run();
      expect(db.prepare('SELECT filters_row_shown,list_sort FROM inbox_navigation_state').get()).toEqual({
        filters_row_shown: 0,
        list_sort: 'oldest',
      });
    } finally {
      db.close();
    }
  });
});
