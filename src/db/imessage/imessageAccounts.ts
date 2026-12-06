/**
 * iMessage account identity and the reimport state. An account is the Messages
 * store Brief reads for this macOS user, never an Apple ID or a handle: one
 * store holds every alias and survives Apple ID changes. Nothing here enables
 * an account on its own; activateImessage runs only after an explicit Connect
 * or Reimport and a successful Full Disk Access probe.
 */
import type { Db } from '../index';
import { getSourceConnection, type SourceAccount } from '../source/sourceAccounts';
import { activateSingleAccount } from '../source/sourceRepositoryHelpers';
import { requireSource } from '../../source/contract';
import { recordChatUnreadStart } from '../inbox/chatUnreadStarts';

export interface ImessageSourceAccount {
  id: string;
  key: string;
  generation: number;
}
export const IMESSAGE_FIXTURE_STORE = 'fixture:imsg-stub';
export const IMESSAGE_STORE_LABEL = 'Messages on this Mac';

export function imessageAccounts(db: Db): SourceAccount[] {
  return db
    .prepare("SELECT * FROM source_accounts WHERE source='imessage' ORDER BY account_key")
    .all() as SourceAccount[];
}
export function enabledImessageAccounts(db: Db): SourceAccount[] {
  return imessageAccounts(db).filter((a) => getSourceConnection(db, a.id).enabled);
}
export interface ImessageCutover {
  account_id: string;
  phase: 'importing' | 'complete' | 'error';
  lower_bound: number | null;
  walk_completed_at: number | null;
  last_success_at: number | null;
  cleanup_error: string | null;
}
export function imessageCutover(db: Db, accountId: string): ImessageCutover | undefined {
  return db.prepare('SELECT * FROM imessage_cutover_state WHERE account_id=?').get(accountId) as
    ImessageCutover | undefined;
}
/**
 * Enable the store's account and record the import. One store is connected at a
 * time: activating a different store disables the others, keeping their records.
 * The first activation also fixes the account's unread start at `now` − 7 days
 * (chatUnreadStarts.ts); a Reimport or reconnect keeps it.
 */
export function activateImessage(
  db: Db,
  storeKey: string,
  lowerBound: number,
  now: number = Date.now(),
): ImessageSourceAccount {
  return db
    .transaction(() => {
      const { account, connection } = activateSingleAccount(
        db,
        'imessage',
        storeKey,
        storeKey === IMESSAGE_FIXTURE_STORE ? 'Messages fixture' : IMESSAGE_STORE_LABEL,
        'imessage-cleanup-pending',
      );
      db.prepare(
        `INSERT INTO imessage_cutover_state(account_id,phase,lower_bound) VALUES(?, 'importing', ?)
    ON CONFLICT(account_id) DO UPDATE SET lower_bound=excluded.lower_bound,
    phase=CASE WHEN phase='complete' THEN 'complete' ELSE 'importing' END`,
      ).run(account.id, lowerBound);
      recordChatUnreadStart(db, account.id, now);
      return { id: account.id, key: account.account_key, generation: connection.generation };
    })
    .immediate();
}
/** A walk finished: fenced by generation so a disconnected import cannot claim completion. */
export function finishImessageWalk(db: Db, accountId: string, generation: number, now: number): void {
  db.transaction(() => {
    const c = getSourceConnection(db, accountId);
    requireSource(c.enabled && c.generation === generation, 'stale-generation');
    db.prepare(
      `UPDATE imessage_cutover_state SET walk_completed_at=coalesce(walk_completed_at,?),last_success_at=?,
      phase=CASE WHEN phase='importing' THEN 'complete' ELSE phase END WHERE account_id=?`,
    ).run(now, now, accountId);
  }).immediate();
}
