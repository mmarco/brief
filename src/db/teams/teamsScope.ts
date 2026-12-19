import type { Db } from '../index';
import { accountsInMode, getAccountMode } from '../accountMode';

/**
 * The work Microsoft accounts whose Teams history the current account mode shows. The mode applies to each Teams
 * source account through `accountsInMode` (unify-teams-shared-surfaces D2); a Teams account's default kind is work,
 * so a Microsoft account that has no Teams source account yet shows only under All accounts and Work.
 */
export function teamsScope(db: Db) {
  const allowed = accountsInMode(db);
  const mode = getAccountMode(db);
  const rows = db
    .prepare(
      `SELECT m.account_key AS key,m.address,coalesce(b.updated_at,0) AS updated,a.id
 FROM microsoft_accounts m LEFT JOIN browser_accounts b ON b.account_key=m.account_key AND b.provider='microsoft'
 LEFT JOIN source_accounts a ON a.account_key=m.account_key AND a.source='teams'
 WHERE m.account_type='work' AND (b.state='connected' OR EXISTS (SELECT 1 FROM teams_account_state st
   WHERE st.account_id=a.id AND st.phase='disconnected-retained')) ORDER BY m.account_key`,
    )
    .all() as { key: string; address: string; updated: number; id: string | null }[];
  return rows.filter((row) => !allowed || (row.id ? allowed.has(row.id) : mode === 'work'));
}
