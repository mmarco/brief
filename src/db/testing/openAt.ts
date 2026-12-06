/**
 * Test-only: open a profile the way `open()` does, but apply migrations only
 * up to `version`. Historical migration tests use it to stop before 035,
 * which drops the legacy tables they exercise.
 */
import Database from 'better-sqlite3';
import { applyMigrations, MIGRATIONS, type Db } from '../index';

export const migrationsUpTo = (version: number) => MIGRATIONS.filter((m) => m.version <= version);

export function openAt(path: string, version: number, onMigrated?: (versions: readonly number[]) => void): Db {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  const applied = applyMigrations(db, migrationsUpTo(version));
  if (applied.length > 0) onMigrated?.(applied);
  return db;
}
