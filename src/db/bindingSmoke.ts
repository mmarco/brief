/**
 * The SQL half of `--brief-smoke` (src/main/smokeBoot.ts,
 * self-contained-mac-install D8): prove better-sqlite3 and sqlite-vec load in
 * a packaged build. In-memory databases only; never the profile.
 */
import Database from 'better-sqlite3';

export function probeSqlite(): void {
  const db = new Database(':memory:');
  try {
    db.prepare('SELECT 1').get();
  } finally {
    db.close();
  }
}

/** `loadVec` is main's allowlisted sqlite-vec loader (src/main/sqliteVecExtension.ts). */
export function probeSqliteVec(loadVec: (db: Database.Database) => void): void {
  const db = new Database(':memory:');
  try {
    loadVec(db);
    db.prepare('SELECT vec_version()').get();
  } finally {
    db.close();
  }
}
