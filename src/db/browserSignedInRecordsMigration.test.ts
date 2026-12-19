import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyMigrations, type Db, MIGRATIONS } from './index';
import { openAt } from './testing/openAt';

describe('migration 125: browser signed-in records', () => {
  let db: Db;
  const migrations = MIGRATIONS.filter(({ version }) => version === 125);
  const schema = () => db.prepare('SELECT type, name, sql FROM sqlite_schema ORDER BY name').all();

  beforeEach(() => {
    db = openAt(':memory:', 124);
  });
  afterEach(() => db.close());

  it('adds only the signed-in records table and its primary key index', () => {
    const before = schema();
    expect(applyMigrations(db, migrations)).toEqual([125]);
    expect(schema()).toContainEqual(
      expect.objectContaining({
        type: 'table',
        name: 'browser_signed_in_records',
      }),
    );
    expect(
      schema().filter((row) => {
        const { name } = row as { name: string };
        return name !== 'browser_signed_in_records' && name !== 'sqlite_autoindex_browser_signed_in_records_1';
      }),
    ).toEqual(before);
    expect(applyMigrations(db, migrations)).toEqual([]);
  });

  it('refuses an unknown provider', () => {
    expect(applyMigrations(db, migrations)).toEqual([125]);
    expect(() =>
      db
        .prepare(
          `
      INSERT INTO browser_signed_in_records (provider, identities_json, usable, recorded_at)
      VALUES ('teams', '[]', 1, 5)
    `,
        )
        .run(),
    ).toThrow(/CHECK constraint failed/);
  });
});
