/**
 * Answers an unchanged repeat of a read from memory (memoize-unchanged-inbox-reads D1, D2, D4). An answer is
 * held per connection under SQLite's `data_version`, which moves whenever another connection commits; the value
 * is read inside the read's own transaction after its first statement, so it describes exactly the snapshot the
 * read sees. It memoizes on any read-only connection inside a transaction: the reader worker in production, and
 * any caller of `listInboxConversations`, which opens its own transaction. `data_version` ignores a connection's
 * own commits, so a writable connection could hold an answer its own write made stale and never memoizes. Callers
 * put every other input of the answer, including any time dependence, in `key`. Answers must be plain
 * structured-cloneable data.
 */
import type { Db } from './index';
import { stmt } from './statements';

export const READ_MEMO_LIMIT = 32;
interface Memo {
  version: number;
  entries: Map<string, unknown>;
}
const memos = new WeakMap<Db, Memo>();

function snapshotVersion(db: Db): number {
  // Starts the transaction's read snapshot if no statement has yet, so the version read next belongs to it.
  stmt(db, 'SELECT 1 FROM sqlite_schema LIMIT 1').get();
  return stmt(db, 'PRAGMA data_version').pluck().get() as number;
}

export function readMemo<T>(db: Db, name: string, key: string, compute: () => T): T {
  if (!db.readonly || !db.inTransaction) return compute();
  const version = snapshotVersion(db);
  let memo = memos.get(db);
  if (!memo || memo.version !== version) {
    memo = { version, entries: new Map() };
    memos.set(db, memo);
  }
  const id = `${name}\u0000${key}`;
  if (memo.entries.has(id)) return structuredClone(memo.entries.get(id)) as T;
  const value = compute();
  if (memo.entries.size >= READ_MEMO_LIMIT) {
    const oldest = memo.entries.keys().next().value;
    if (oldest !== undefined) memo.entries.delete(oldest);
  }
  memo.entries.set(id, structuredClone(value));
  return value;
}

/** Drops `db`'s held answers, so its next read recomputes (the hot-read probe times real reads, never hits). */
export function forgetReadMemos(db: Db): void {
  memos.delete(db);
}
