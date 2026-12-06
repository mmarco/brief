import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
export function markAppleMailCutoverError(db: Db, accountId: string, code: string): void {
  db.prepare("UPDATE apple_mail_cutover_state SET phase='error',cleanup_error=? WHERE account_id=?").run(
    code,
    accountId,
  );
}
export function completeAppleMailCutover(db: Db, accountId: string, at: number): void {
  db.prepare(
    "UPDATE apple_mail_cutover_state SET phase='complete',last_success_at=?,cleanup_error=NULL WHERE account_id=?",
  ).run(at, accountId);
}
export function appleMailAccountAuthority(db: Db, accountId: string): { authority: string } | undefined {
  return stmt(db, 'SELECT authority FROM apple_mail_accounts WHERE account_id=?').get(accountId) as
    { authority: string } | undefined;
}
import { stmt } from '../statements';
import {
  ensureSourceAccount,
  getSourceConnection,
  setSourceEnabled,
  type SourceAccount,
} from '../source/sourceAccounts';
import { requireSource } from '../../source/contract';
import type { MailStoreBinding } from '../../connectors/apple-mail/source-reader';
export interface AppleMailAccount extends SourceAccount {
  epoch: string;
  authority: string;
  /** The account's own address from the macOS Accounts database (migration 050), when known. */
  own_address: string | null;
}
export interface AppleMailStore extends MailStoreBinding {
  epoch: string;
}
export function appleMailAccounts(db: Db): AppleMailAccount[] {
  return stmt(
    db,
    'SELECT a.*,m.* FROM source_accounts a JOIN apple_mail_accounts m ON m.account_id=a.id ORDER BY a.account_key',
  ).all() as AppleMailAccount[];
}
export function mailControlGeneration(db: Db): number {
  return (
    stmt(db, 'SELECT generation FROM apple_mail_control WHERE singleton=1').get() as {
      generation: number;
    }
  ).generation;
}
export function advanceMailControl(db: Db): number {
  stmt(db, 'UPDATE apple_mail_control SET generation=generation+1 WHERE singleton=1').run();
  return mailControlGeneration(db);
}
function selectedMailAccounts(db: Db, accountId?: string): AppleMailAccount[] {
  const accounts = appleMailAccounts(db);
  const targets = accountId === undefined ? accounts : accounts.filter((a) => a.id === accountId);
  requireSource(accountId === undefined || targets.length === 1, 'unknown-mail-account');
  return targets;
}
export function keepAppleMailData(db: Db, accountId?: string): void {
  db.transaction(() => {
    const targets = selectedMailAccounts(db, accountId);
    for (const account of targets)
      requireSource(getSourceConnection(db, account.id).phase === 'idle', 'mail-cleanup-pending');
    advanceMailControl(db);
    for (const account of targets) setSourceEnabled(db, account.id, false);
  }).immediate();
}
export function beginAppleMailDeletion(db: Db, accountId?: string): void {
  db.transaction(() => {
    const targets = selectedMailAccounts(db, accountId);
    // An unfinished deletion may begin again: that is how a retry resumes its stages.
    for (const account of targets)
      requireSource(['idle', 'deleting'].includes(getSourceConnection(db, account.id).phase), 'mail-cleanup-pending');
    advanceMailControl(db);
    stmt(db, 'INSERT OR IGNORE INTO apple_mail_disconnect_pending VALUES(1)').run();
    for (const account of targets) {
      setSourceEnabled(db, account.id, false);
      stmt(db, "UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(account.id);
    }
  }).immediate();
}
export function bindAppleMailStore(
  db: Db,
  binding: MailStoreBinding,
  authorities: string[],
  activate: boolean,
  control: number,
  lower: number,
): {
  store: AppleMailStore;
  accounts: AppleMailAccount[];
} {
  return db
    .transaction(() => {
      requireSource(control === mailControlGeneration(db), 'stale-mail-control');
      // Pending deletion fences its selected account, not unrelated stores.
      let store = stmt(db, 'SELECT * FROM apple_mail_stores WHERE active=1').get() as AppleMailStore | undefined;
      const changed =
        store && (store.path !== binding.path || store.device !== binding.device || store.inode !== binding.inode);
      requireSource(activate || (!!store && !changed), 'mail-store-reimport-required');
      if (changed) {
        for (const a of appleMailAccounts(db))
          if (getSourceConnection(db, a.id).enabled) setSourceEnabled(db, a.id, false);
        stmt(db, 'UPDATE apple_mail_stores SET active=0').run();
        store = undefined;
      }
      if (!store) {
        store = { ...binding, epoch: randomUUID() };
        stmt(db, 'INSERT INTO apple_mail_stores(epoch,path,device,inode) VALUES(?,?,?,?)').run(
          store.epoch,
          store.path,
          store.device,
          store.inode,
        );
      }
      if (activate)
        for (const authority of authorities) {
          const a = ensureSourceAccount(db, 'apple-mail', JSON.stringify([store.epoch, authority]), authority);
          stmt(db, 'INSERT OR IGNORE INTO apple_mail_accounts(account_id,epoch,authority) VALUES(?,?,?)').run(
            a.id,
            store.epoch,
            authority,
          );
          const c = getSourceConnection(db, a.id);
          requireSource(c.phase === 'idle', 'mail-cleanup-pending');
          if (!c.enabled) setSourceEnabled(db, a.id, true);
          stmt(
            db,
            "INSERT INTO apple_mail_cutover_state(account_id,phase,lower_bound) VALUES(?,'importing',?) ON CONFLICT(account_id) DO UPDATE SET phase='importing',lower_bound=excluded.lower_bound",
          ).run(a.id, lower);
        }
      return {
        store,
        accounts: appleMailAccounts(db).filter(
          (a) => a.epoch === store!.epoch && getSourceConnection(db, a.id).enabled,
        ),
      };
    })
    .immediate();
}

/**
 * Records each account's own address for a store epoch (migration 050): the
 * addresses the Accounts database gave, and none for an account it no longer
 * describes. Never touches records, parties or contexts.
 */
export function recordAppleMailOwnAddresses(db: Db, epoch: string, addresses: ReadonlyMap<string, string>): void {
  // A profile older than 050 (only tests seed one through today's driver) has no column to fill.
  if (!stmt(db, "SELECT 1 FROM pragma_table_info('apple_mail_accounts') WHERE name='own_address'").get()) return;
  // Immediate: it reads then writes, and a deferred transaction cannot upgrade once another connection
  // (a worker at boot) has committed since its read; SQLite refuses at once and busy_timeout never waits.
  db.transaction(() => {
    for (const row of stmt(db, 'SELECT account_id,authority FROM apple_mail_accounts WHERE epoch=?').all(
      epoch,
    ) as Array<{ account_id: string; authority: string }>)
      stmt(db, 'UPDATE apple_mail_accounts SET own_address=? WHERE account_id=?').run(
        addresses.get(row.authority) ?? null,
        row.account_id,
      );
  }).immediate();
}
