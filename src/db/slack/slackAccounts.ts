/**
 * Slack accounts and their Brief-owned slacrawl stores (add-slack-source).
 *
 * An account is the signed-in user in one workspace, keyed
 * `slack:<team>:<user>` from what Slack's auth.test reported. Several run side
 * by side: activating one never touches another (`activateAccount`). Nothing
 * here enables an account on its own: activateSlack runs only after an explicit
 * Add Slack workspace or Sign in again whose session Slack verified.
 *
 * slack_accounts binds an account to its private store directory. The row goes
 * with the store at Disconnect (D121); a later sign-in makes a new store with
 * a new epoch, and the walk confirms records by identity.
 */
import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { stmt } from '../statements';
import { getSourceConnection, type SourceAccount } from '../source/sourceAccounts';
import { activateAccount } from '../source/sourceRepositoryHelpers';
import { currentRecordSql } from '../source/sourceRecords';
import { resetSlackRefusals } from './slackConversations';
import { requireSource } from '../../source/contract';

export const SLACK_KEY_PREFIX = 'slack:';
export interface SlackSourceAccount {
  id: string;
  key: string;
  generation: number;
}
export interface SlackAccountRow {
  account_id: string;
  store_id: string;
  store_epoch: string;
  team_id: string;
  enterprise_id: string | null;
  user_id: string;
  team_name: string;
  team_url: string;
  window_days: number;
  lower_bound: number | null;
  first_import_done_at: number | null;
  last_success_at: number | null;
  catalog_read_at: number | null;
  counts_read_at: number | null;
  suggest_read_at: number | null;
  catalog_failed_at: number | null;
  suggest_failed_at: number | null;
  selection_confirmed_at: number | null;
  paused_until: number | null;
  session_lost_at: number | null;
  created_at: number;
  /** The followed-threads view (migration 057): last read, and the newest `latest_reply` seen. */
  threads_checked_at: number | null;
  /** When the workspace's custom emoji list was last read (add-slack-custom-emoji-images, D5). */
  emoji_checked_at: number | null;
  threads_until: string | null;
  /** The view's last failure (migration 060), cleared by a read that succeeds: Slack's thread unreads wait out the cadence after it. */
  threads_failed_at: number | null;
}

const ID = /^[A-Z0-9]{2,40}$/;
/** `slack:T0123:U0456`: the workspace and the signed-in user, as Slack reported them. */
export function slackAccountKey(teamId: string, userId: string): string {
  requireSource(ID.test(teamId) && ID.test(userId), 'invalid-slack-account');
  return `${SLACK_KEY_PREFIX}${teamId}:${userId}`;
}
export function parseSlackAccountKey(key: string): { teamId: string; userId: string } | null {
  const m = /^slack:([A-Z0-9]{2,40}):([A-Z0-9]{2,40})$/.exec(key);
  return m ? { teamId: m[1]!, userId: m[2]! } : null;
}

export function slackAccounts(db: Db): SourceAccount[] {
  return stmt(db, "SELECT * FROM source_accounts WHERE source='slack' ORDER BY account_key").all() as SourceAccount[];
}
export function enabledSlackAccounts(db: Db): SourceAccount[] {
  return slackAccounts(db).filter((a) => getSourceConnection(db, a.id).enabled);
}
export function slackAccountByKey(db: Db, key: string): SourceAccount | undefined {
  return stmt(db, "SELECT * FROM source_accounts WHERE source='slack' AND account_key=?").get(key) as
    SourceAccount | undefined;
}
export function slackAccount(db: Db, accountId: string): SlackAccountRow | undefined {
  return stmt(db, 'SELECT * FROM slack_accounts WHERE account_id=?').get(accountId) as SlackAccountRow | undefined;
}

export interface ActivateSlack {
  teamId: string;
  userId: string;
  teamName: string;
  teamUrl: string;
  enterpriseId: string | null;
  windowDays: number;
  now: number;
}
/**
 * Enable the account Slack verified and bind a store to it: the existing one
 * on Sign in again, a new one (new id and epoch) when it has none. Clears a
 * lost session and a pause. Refused while the account's deletion is pending.
 */
export function activateSlack(
  db: Db,
  o: ActivateSlack,
): SlackSourceAccount & { storeId: string; storeEpoch: string; newStore: boolean } {
  return db
    .transaction(() => {
      const key = slackAccountKey(o.teamId, o.userId);
      const { account, connection } = activateAccount(db, 'slack', key, o.teamName, 'slack-cleanup-pending');
      const existing = slackAccount(db, account.id);
      if (existing) {
        stmt(
          db,
          `UPDATE slack_accounts SET team_name=?,team_url=?,enterprise_id=?,window_days=?,session_lost_at=NULL,paused_until=NULL WHERE account_id=?`,
        ).run(o.teamName, o.teamUrl, o.enterpriseId, o.windowDays, account.id);
        if (o.windowDays !== existing.window_days) widenOrNarrow(db, account.id, existing, o.windowDays, o.now);
        // A new session may read what the old one could not: Slack's earlier refusals are forgotten.
        resetSlackRefusals(db, account.id);
        return {
          id: account.id,
          key,
          generation: connection.generation,
          storeId: existing.store_id,
          storeEpoch: existing.store_epoch,
          newStore: false,
        };
      }
      const storeId = randomUUID(),
        storeEpoch = randomUUID();
      stmt(
        db,
        `INSERT INTO slack_accounts(account_id,store_id,store_epoch,team_id,enterprise_id,user_id,team_name,team_url,window_days,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        account.id,
        storeId,
        storeEpoch,
        o.teamId,
        o.enterpriseId,
        o.userId,
        o.teamName,
        o.teamUrl,
        o.windowDays,
        o.now,
      );
      // A new store walks every conversation again from the window start, from the top (none of the old store's walk
      // marks hold for it); records are confirmed by identity. A workspace signed in for the first time has nothing to reset.
      if (stmt(db, 'SELECT 1 FROM slack_conversations WHERE account_id=? LIMIT 1').get(account.id)) {
        stmt(
          db,
          'UPDATE slack_conversations SET imported_mark=NULL,reached_window=0,walked_oldest=NULL,walked_newest=NULL,import_since=NULL WHERE account_id=?',
        ).run(account.id);
        // So may a new store's session: Slack's earlier refusals are forgotten (rows kept from a keep-Disconnect).
        resetSlackRefusals(db, account.id);
      }
      return { id: account.id, key, generation: connection.generation, storeId, storeEpoch, newStore: true };
    })
    .immediate();
}

function widenOrNarrow(db: Db, accountId: string, row: SlackAccountRow, days: number, now: number): void {
  stmt(db, 'UPDATE slack_accounts SET window_days=? WHERE account_id=?').run(days, accountId);
  if (days <= row.window_days) return;
  // A wider window reaches further back: every conversation walks to the new start once more. Only further back: the
  // start was frozen when the first walk began, so a wider window counted from today can still start after it (a window
  // frozen long ago), and moving the start up would narrow what is imported and walk everything again for nothing.
  const wider = now - days * 86_400_000;
  if (row.lower_bound !== null && wider >= row.lower_bound) return;
  stmt(db, 'UPDATE slack_accounts SET lower_bound=?,first_import_done_at=NULL WHERE account_id=?').run(
    wider,
    accountId,
  );
  stmt(db, 'UPDATE slack_conversations SET reached_window=0 WHERE account_id=?').run(accountId);
}

/** Change an account's import window (Settings). */
export function setSlackWindow(db: Db, accountId: string, days: number, now: number): void {
  db.transaction(() => {
    const row = slackAccount(db, accountId);
    requireSource(row, 'unknown-slack-account');
    if (row.window_days !== days) widenOrNarrow(db, accountId, row, days, now);
  }).immediate();
}

/** The window's lower bound, frozen when the first walk starts. */
export function slackLowerBound(db: Db, accountId: string, now: number): number {
  const row = slackAccount(db, accountId);
  requireSource(row, 'unknown-slack-account');
  if (row.lower_bound !== null) return row.lower_bound;
  const lower = now - row.window_days * 86_400_000;
  stmt(db, 'UPDATE slack_accounts SET lower_bound=? WHERE account_id=?').run(lower, accountId);
  return lower;
}

/** Slack refused the session read through this store: Sign in again. Scoped to the store's epoch. */
export function markSlackSessionLost(db: Db, accountId: string, storeEpoch: string, now: number): void {
  stmt(db, 'UPDATE slack_accounts SET session_lost_at=? WHERE account_id=? AND store_epoch=?').run(
    now,
    accountId,
    storeEpoch,
  );
}
/** Two rate-limited answers in a row: no check before `until` (D119). */
export function pauseSlack(db: Db, accountId: string, until: number): void {
  stmt(db, 'UPDATE slack_accounts SET paused_until=? WHERE account_id=?').run(until, accountId);
}
/** A read succeeded: its time, and (catalog, suggestions) the end of an earlier failure. */
export function markSlackRead(
  db: Db,
  accountId: string,
  what: 'catalog' | 'counts' | 'suggest' | 'emoji',
  now: number,
): void {
  const sql =
    what === 'emoji'
      ? 'emoji_checked_at=?'
      : what === 'catalog'
        ? 'catalog_read_at=?,catalog_failed_at=NULL'
        : what === 'suggest'
          ? 'suggest_read_at=?,suggest_failed_at=NULL'
          : 'counts_read_at=?';
  stmt(db, `UPDATE slack_accounts SET ${sql} WHERE account_id=?`).run(now, accountId);
}
/** The picker's catalog or suggestion read failed (D118): the picker says so and offers a retry; earlier reads stay. */
export function markSlackReadFailed(db: Db, accountId: string, what: 'catalog' | 'suggest', now: number): void {
  stmt(
    db,
    `UPDATE slack_accounts SET ${what === 'catalog' ? 'catalog_failed_at' : 'suggest_failed_at'}=? WHERE account_id=?`,
  ).run(now, accountId);
}
/** A check finished: fenced by generation so a disconnected import cannot claim success. */
export function finishSlackCheck(
  db: Db,
  accountId: string,
  generation: number,
  firstImportDone: boolean,
  now: number,
): void {
  db.transaction(() => {
    const c = getSourceConnection(db, accountId);
    requireSource(c.enabled && c.generation === generation, 'stale-generation');
    stmt(
      db,
      `UPDATE slack_accounts SET last_success_at=?, first_import_done_at=CASE WHEN ? THEN coalesce(first_import_done_at,?) ELSE first_import_done_at END
      WHERE account_id=?`,
    ).run(now, firstImportDone ? 1 : 0, now, accountId);
  }).immediate();
}
/** The store binding goes with the store (D121); the conversation selection stays. */
export function forgetSlackStore(db: Db, accountId: string): void {
  stmt(db, 'DELETE FROM slack_accounts WHERE account_id=?').run(accountId);
}
/** Every store directory Brief still knows, for boot's cleanup of unbound ones. */
export function slackStoreIds(db: Db): Set<string> {
  return new Set(
    (stmt(db, 'SELECT store_id FROM slack_accounts').all() as Array<{ store_id: string }>).map((r) => r.store_id),
  );
}
/**
 * A workspace's imported messages, counted on main for a Settings row read
 * without the retrieval worker's facts (the status rows of source actions).
 */
export function slackMessageCount(db: Db, accountId: string): number {
  return (
    stmt(
      db,
      `SELECT count(*) n FROM slack_messages m WHERE m.account_id=? AND ${currentRecordSql('m', '?', 'active')}`,
    ).get(accountId, accountId) as { n: number }
  ).n;
}
/** The signed-in user's own profile card in a workspace, for naming whom Sign in again expected. */
export function slackSelfProfile(
  db: Db,
  accountId: string,
  userId: string,
): { email: string | null; realName: string | null; displayName: string | null } | undefined {
  return stmt(
    db,
    'SELECT email, real_name realName, display_name displayName FROM slack_profiles WHERE account_id=? AND user_id=?',
  ).get(accountId, userId) as { email: string | null; realName: string | null; displayName: string | null } | undefined;
}
