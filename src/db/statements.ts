/**
 * One prepared statement per connection and SQL text, for hot source-ingestion
 * paths. better-sqlite3 frees a statement's native memory only when the JS
 * object is garbage collected, and ingestion's JS heap stays small enough that
 * collection rarely runs: preparing per call grew the backfill worker's RSS by
 * about 70 MB per 500 imported messages (5,000 messages peaked near 800 MB).
 * Callers pass constant SQL (or a small bounded family, such as IN lists of up
 * to 400 placeholders), so each cache stays small. Never pass user text as SQL.
 */
import type { Statement } from 'better-sqlite3';
import type { Db } from './index';

const caches = new WeakMap<Db, Map<string, Statement>>();
export function stmt(db: Db, sql: string): Statement {
  let cache = caches.get(db);
  if (!cache) {
    cache = new Map();
    caches.set(db, cache);
  }
  let statement = cache.get(sql);
  if (!statement) {
    statement = db.prepare(sql);
    cache.set(sql, statement);
  }
  return statement;
}
