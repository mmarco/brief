/**
 * The items and containers that a run set aside (make-source-imports-resilient D5, D6). The rows are kept for each
 * account, not for each generation: a Disconnect that keeps the data raises the generation and keeps the checkpoints,
 * so a later Connect continues after the set-aside items and still needs them. The rows go with the account's data.
 *
 * Writes come from the batch envelope only, in the transaction that commits the page (D4). A connector reads its due
 * items through `setAsidePorts`. The table holds provider ids only, and no read here gives a key to a page.
 */
import { isSetAsideKind, type SetAsideItem, type SetAsideKind } from '../../source/itemErrors';
import type { Db } from '../index';
import { stmt } from '../statements';

export const SET_ASIDE_FIRST_WAIT_MS = 3_600_000;
export const SET_ASIDE_MAX_WAIT_MS = 86_400_000;
/** The most set-aside items that 1 run tries again before new work. */
export const SET_ASIDE_RETRY_LIMIT = 20;
/** The key prefix of an item with no usable id (D2). It is counted and listed, and never tried again. */
const PAGE_KEY_PREFIX = 'page:';
/** A row with no usable id leaves the counts and the list this many days after its first failure (D2). */
export const SET_ASIDE_PAGE_ROW_DAYS = 30;
const PAGE_ROW_MS = SET_ASIDE_PAGE_ROW_DAYS * 86_400_000;
const IS_PAGE_ROW = `substr(item_key,1,${PAGE_KEY_PREFIX.length})='${PAGE_KEY_PREFIX}'`;
/** True for a row that the reads still show: a row with a real key, or a page: row of 30 days or less. 1 parameter: now. */
const SHOWN = `NOT (${IS_PAGE_ROW} AND first_failed_at < ? - ${PAGE_ROW_MS})`;

/** The wait after the failure number `tries`: 1 h, doubled after each failure, at most 24 h. */
export function setAsideWaitMs(tries: number): number {
  const exponent = Math.min(Math.max(Math.trunc(tries), 1) - 1, 30);
  return Math.min(SET_ASIDE_MAX_WAIT_MS, SET_ASIDE_FIRST_WAIT_MS * 2 ** exponent);
}

/**
 * `setAsideWaitMs` as an SQL expression of a tries column or parameter. A file queue uses it to give a failed job its
 * next try (make-source-imports-resilient D9).
 */
export function setAsideWaitSql(tries: string): string {
  // After 5 doublings the wait is more than 24 h, so the shift stops there.
  return `min(${SET_ASIDE_MAX_WAIT_MS},${SET_ASIDE_FIRST_WAIT_MS}<<min(max(${tries},1)-1,5))`;
}

/** Records a failure of each item: a new row, or 1 more try with a longer wait. */
export function recordSetAside(db: Db, accountId: string, items: readonly SetAsideItem[], now: number): void {
  if (items.length === 0) return;
  // A row with no usable id is never tried again: it goes 30 days after its first failure (D2).
  const prune = stmt(
    db,
    `DELETE FROM source_set_aside_items WHERE account_id=? AND ${IS_PAGE_ROW} AND first_failed_at < ? - ${PAGE_ROW_MS}`,
  );
  const read = stmt(db, 'SELECT tries FROM source_set_aside_items WHERE account_id=? AND kind=? AND item_key=?');
  const write = stmt(
    db,
    `INSERT INTO source_set_aside_items
       (account_id,kind,item_key,container_key,reason_code,first_failed_at,last_tried_at,tries,next_try_at)
     VALUES (?,?,?,?,?,?,?,?,?)
     ON CONFLICT(account_id,kind,item_key) DO UPDATE SET
       container_key=excluded.container_key, reason_code=excluded.reason_code,
       last_tried_at=excluded.last_tried_at, tries=excluded.tries, next_try_at=excluded.next_try_at`,
  );
  db.transaction(() => {
    prune.run(accountId, now);
    for (const item of items) {
      const before = read.get(accountId, item.kind, item.key) as { tries: number } | undefined;
      const tries = (before?.tries ?? 0) + 1;
      write.run(
        accountId,
        item.kind,
        item.key,
        item.containerKey ?? null,
        item.code,
        now,
        now,
        tries,
        now + setAsideWaitMs(tries),
      );
    }
  })();
}

/** Deletes the rows of the items that a later read gave. */
export function restoreSetAside(
  db: Db,
  accountId: string,
  items: ReadonlyArray<{ kind: SetAsideKind; key: string }>,
): void {
  if (items.length === 0) return;
  const remove = stmt(db, 'DELETE FROM source_set_aside_items WHERE account_id=? AND kind=? AND item_key=?');
  db.transaction(() => {
    for (const item of items) remove.run(accountId, item.kind, item.key);
  })();
}

/**
 * For each Db: true when the profile has the table of migration 107. Only a found table is kept: a test can apply the
 * later migrations to the same handle, and then the next call sees the table. Only a test holds a profile from before
 * migration 107 and runs a driver on it; there the reads of a run find nothing set aside.
 */
const setAsideTable = new WeakMap<Db, boolean>();
function hasSetAsideTable(db: Db): boolean {
  if (setAsideTable.get(db)) return true;
  const has =
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='source_set_aside_items'").get() !== undefined;
  if (has) setAsideTable.set(db, true);
  return has;
}

interface DueRow {
  kind: string;
  item_key: string;
  container_key: string | null;
  reason_code: string;
  tries: number;
}

/**
 * The items whose wait has ended, the longest due first, up to `limit`. Never an item with no usable id. `kinds`: only
 * the items of these kinds (default every kind).
 */
export function dueSetAside(
  db: Db,
  accountId: string,
  now: number,
  limit: number,
  kinds?: readonly SetAsideKind[],
): Array<SetAsideItem & { tries: number }> {
  if (limit <= 0 || !hasSetAsideTable(db) || kinds?.length === 0) return [];
  const ofKinds = kinds === undefined ? '' : ` AND kind IN (${kinds.map(() => '?').join(',')})`;
  const rows = stmt(
    db,
    `SELECT kind,item_key,container_key,reason_code,tries FROM source_set_aside_items
     WHERE account_id=? AND next_try_at<=? AND substr(item_key,1,${PAGE_KEY_PREFIX.length})<>'${PAGE_KEY_PREFIX}'${ofKinds}
     ORDER BY next_try_at,first_failed_at,kind,item_key LIMIT ?`,
  ).all(accountId, now, ...(kinds ?? []), Math.trunc(limit)) as DueRow[];
  const due: Array<SetAsideItem & { tries: number }> = [];
  for (const row of rows) {
    if (!isSetAsideKind(row.kind)) continue;
    due.push({
      kind: row.kind,
      key: row.item_key,
      ...(row.container_key !== null ? { containerKey: row.container_key } : {}),
      code: row.reason_code,
      tries: row.tries,
    });
  }
  return due;
}

/**
 * The keys of the account's set-aside items of 1 kind, due or not, with no item that has no usable id. A connector that
 * finds such an item in a later read restores it (Slack, make-source-imports-resilient 9.2).
 */
export function setAsideKeys(db: Db, accountId: string, kind: SetAsideKind): Set<string> {
  if (!hasSetAsideTable(db)) return new Set();
  const keys = stmt(
    db,
    `SELECT item_key FROM source_set_aside_items
     WHERE account_id=? AND kind=? AND substr(item_key,1,${PAGE_KEY_PREFIX.length})<>'${PAGE_KEY_PREFIX}'`,
  )
    .pluck()
    .all(accountId, kind) as string[];
  return new Set(keys);
}

/**
 * The reason code of each set-aside item of 1 kind, due or not, by key, with no item that has no usable id. Google
 * Calendar tells a calendar that waits after no answer from one that Google refused (review S1).
 */
export function setAsideReasons(db: Db, accountId: string, kind: SetAsideKind): Map<string, string> {
  if (!hasSetAsideTable(db)) return new Map();
  const rows = stmt(
    db,
    `SELECT item_key,reason_code FROM source_set_aside_items
     WHERE account_id=? AND kind=? AND substr(item_key,1,${PAGE_KEY_PREFIX.length})<>'${PAGE_KEY_PREFIX}'`,
  ).all(accountId, kind) as Array<{ item_key: string; reason_code: string }>;
  return new Map(rows.map((row) => [row.item_key, row.reason_code]));
}

/**
 * The keys of the account's set-aside items of 1 kind that have no usable id (`page:` keys). A source that reads its
 * whole list at every run takes the rows that its read no longer gives off the list (Google Contacts, review S5).
 */
export function setAsidePageKeys(db: Db, accountId: string, kind: SetAsideKind): Set<string> {
  if (!hasSetAsideTable(db)) return new Set();
  const keys = stmt(db, `SELECT item_key FROM source_set_aside_items WHERE account_id=? AND kind=? AND ${IS_PAGE_ROW}`)
    .pluck()
    .all(accountId, kind) as string[];
  return new Set(keys);
}

/** The number of set-aside items of each kind, items with no usable id of 30 days or less included. */
export function setAsideCounts(
  db: Db,
  accountId: string,
  now: number = Date.now(),
): Partial<Record<SetAsideKind, number>> {
  const rows = stmt(
    db,
    `SELECT kind,count(*) AS n FROM source_set_aside_items WHERE account_id=? AND ${SHOWN} GROUP BY kind ORDER BY kind`,
  ).all(accountId, now) as Array<{ kind: string; n: number }>;
  const counts: Partial<Record<SetAsideKind, number>> = {};
  for (const row of rows) if (isSetAsideKind(row.kind)) counts[row.kind] = row.n;
  return counts;
}

/**
 * The set-aside items for the list read: kind, reason and times, with no key. An item with no usable id is never
 * tried again, so its next try is null, and it is not listed after 30 days.
 */
export function listSetAside(
  db: Db,
  accountId: string,
  now: number = Date.now(),
): Array<{ kind: SetAsideKind; reasonCode: string; firstFailedAt: number; nextTryAt: number | null }> {
  const rows = stmt(
    db,
    `SELECT kind,reason_code,first_failed_at,next_try_at,${IS_PAGE_ROW} AS no_id
     FROM source_set_aside_items WHERE account_id=? AND ${SHOWN} ORDER BY first_failed_at,kind,item_key`,
  ).all(accountId, now) as Array<{
    kind: string;
    reason_code: string;
    first_failed_at: number;
    next_try_at: number;
    no_id: number;
  }>;
  const list: Array<{ kind: SetAsideKind; reasonCode: string; firstFailedAt: number; nextTryAt: number | null }> = [];
  for (const row of rows) {
    if (!isSetAsideKind(row.kind)) continue;
    list.push({
      kind: row.kind,
      reasonCode: row.reason_code,
      firstFailedAt: row.first_failed_at,
      nextTryAt: row.no_id ? null : row.next_try_at,
    });
  }
  return list;
}

/**
 * Deletes every set-aside row of the account, with its data (`finishSourceAccountDeletion`). A Reimport, a Disconnect
 * that keeps the data and a later Connect keep the rows: they continue from the checkpoints, past the set-aside items
 * (make-source-imports-resilient D5).
 */
export function clearSetAside(db: Db, accountId: string): void {
  stmt(db, 'DELETE FROM source_set_aside_items WHERE account_id=?').run(accountId);
}

/**
 * Gives the due items to 1 run and moves the next try of each by its current wait, with the same tries. A run that
 * reads an item again writes it in its envelope: a restore deletes the row, and a new failure records 1 more try. A
 * run that cannot try an item now (its chat is not listed, or the connector retries other kinds only) writes nothing,
 * and the moved next try lets the other due items have the next turn.
 */
export function takeDueSetAside(
  db: Db,
  accountId: string,
  now: number,
  limit: number,
  kinds?: readonly SetAsideKind[],
): Array<SetAsideItem & { tries: number }> {
  if (limit <= 0 || !hasSetAsideTable(db)) return [];
  const move = stmt(
    db,
    `UPDATE source_set_aside_items SET last_tried_at=?, next_try_at=? + ${setAsideWaitSql('tries')}
     WHERE account_id=? AND kind=? AND item_key=?`,
  );
  return db.transaction(() => {
    const due = dueSetAside(db, accountId, now, limit, kinds);
    for (const item of due) move.run(now, now, accountId, item.kind, item.key);
    return due;
  })();
}

/**
 * The port that a driver adds to its connector: the due items, at most `SET_ASIDE_RETRY_LIMIT` for each read.
 * `kinds`: only the items of these kinds, so that a connector takes each kind at the place where it reads it (review
 * S6).
 */
export function setAsidePorts(
  db: Db,
  accountId: string,
  now: () => number,
): { dueSetAside(limit: number, kinds?: readonly SetAsideKind[]): Array<SetAsideItem & { tries: number }> } {
  return {
    dueSetAside: (limit, kinds) => takeDueSetAside(db, accountId, now(), Math.min(limit, SET_ASIDE_RETRY_LIMIT), kinds),
  };
}
