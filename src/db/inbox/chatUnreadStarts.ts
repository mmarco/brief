/**
 * Messages and WhatsApp unread starts (complete-uat-ws02-inbox-unread-attention D1–D4, migration 081). iMessage and
 * WhatsApp report no read state, so Brief reads an incoming message with no Brief choice as unread when its source
 * timestamp is at or after its account's unread start: one fixed instant per account, recorded the first time the
 * account is activated as that activation time minus CHAT_UNREAD_SEED_MS, or at the upgrade for an account that was
 * already connected. The start never moves afterwards: no read uses `now`, and an account Delete keeps the row
 * (sourceRetention.ts ACCOUNT_STATE_TABLES leaves it out on purpose; D3), so a reconnect never reseeds.
 *
 * This module owns the table. The unread rule (recordReadState.ts, chat/adapters/readSql.ts) reads the start through
 * chatUnreadStartSql; an account without a row binds NO_CHAT_UNREAD_START, so it has no default-unread message and
 * never falls back to a rolling window.
 */
import type { Db } from '../index';
import { stmt } from '../statements';

/** How far back the first activation seeds unread: the previous seven days. */
export const CHAT_UNREAD_SEED_MS = 7 * 24 * 60 * 60 * 1000;

/** The start an account without a row binds: no message is that late, so none is default-unread. */
export const NO_CHAT_UNREAD_START = Number.MAX_SAFE_INTEGER;

/**
 * The unread start of the account `account` names (an SQL expression: a column such as `m.account_id`, or a
 * parameter such as `@account`), as SQL. A parameter keeps the expression constant for the read, so an index seeks
 * `timestamp>=` it; a column is a primary-key lookup per row.
 */
export function chatUnreadStartSql(account: string): string {
  return `coalesce((SELECT cus.starts_at FROM chat_unread_starts cus WHERE cus.account_id=${account}),${NO_CHAT_UNREAD_START})`;
}

/** Records the account's start at its first activation (`now`, main's clock); a later activation changes nothing. */
export function recordChatUnreadStart(db: Db, accountId: string, now: number): void {
  stmt(
    db,
    "INSERT OR IGNORE INTO chat_unread_starts(account_id,starts_at,origin,recorded_at) VALUES(?,?,'connect',?)",
  ).run(accountId, now - CHAT_UNREAD_SEED_MS, now);
}

/** Each account's start; an account without a row maps to NO_CHAT_UNREAD_START. */
export function chatUnreadStartsOf(db: Db, accountIds: readonly string[]): Map<string, number> {
  if (accountIds.length === 0) return new Map();
  const held = new Map(
    (
      stmt(
        db,
        'SELECT account_id id,starts_at startsAt FROM chat_unread_starts WHERE account_id IN (SELECT value FROM json_each(?))',
      ).all(JSON.stringify(accountIds)) as Array<{ id: string; startsAt: number }>
    ).map((row) => [row.id, row.startsAt]),
  );
  return new Map(accountIds.map((id) => [id, held.get(id) ?? NO_CHAT_UNREAD_START]));
}
