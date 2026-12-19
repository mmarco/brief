import { TEAMS_NOTES_ID } from '../../shared/web/teamsSource';
import type { Db } from '../index';
import { TEAMS_ACCOUNT } from './teamsAccountSql';
import { ensureTeamsAccount } from './teamsSourceAccounts';
import { ALLOWED_BACKFILL_DAYS, DEFAULT_BACKFILL_DAYS } from '../../shared/web/backfillWindow';
import type { TeamsImportSettings } from '../../shared/web/teamsView';

function requireWorkAccount(db: Db, accountKey: string): void {
  const account = db
    .prepare("SELECT 1 AS ok FROM microsoft_accounts WHERE account_key=? AND account_type='work'")
    .get(accountKey);
  if (!account) throw new Error('teams-work-account-required');
}

export function getTeamsImportSettings(db: Db, accountKey: string): TeamsImportSettings {
  requireWorkAccount(db, accountKey);
  const setting = db
    .prepare(`SELECT window_days AS days FROM teams_import_settings WHERE account_id=${TEAMS_ACCOUNT}`)
    .get(accountKey) as { days: number } | undefined;
  const selected = db
    .prepare(`SELECT conversation FROM teams_import_choices WHERE account_id=${TEAMS_ACCOUNT} ORDER BY conversation`)
    .all(accountKey) as { conversation: string }[];
  return { windowDays: setting?.days ?? DEFAULT_BACKFILL_DAYS, selected: selected.map((row) => row.conversation) };
}

export function setTeamsImportWindow(db: Db, accountKey: string, days: number): TeamsImportSettings {
  if (!ALLOWED_BACKFILL_DAYS.some((allowed) => allowed === days)) throw new Error('teams-window-invalid');
  requireWorkAccount(db, accountKey);
  db.prepare(
    `INSERT INTO teams_import_settings(account_id,window_days) VALUES(?,?)
    ON CONFLICT(account_id) DO UPDATE SET window_days=excluded.window_days`,
  ).run(ensureTeamsAccount(db, accountKey), days);
  return getTeamsImportSettings(db, accountKey);
}

export function setTeamsImportChoice(
  db: Db,
  accountKey: string,
  conversation: string,
  selected: boolean,
): TeamsImportSettings {
  requireWorkAccount(db, accountKey);
  if (selected) {
    // This fixed identifier belongs to the signed-in work member. Do not revive a revoked row.
    if (conversation === TEAMS_NOTES_ID)
      db.prepare(
        "INSERT INTO teams_conversations(account_id,conversation,kind,name,accessible) VALUES(?,?,'direct','Chat with yourself',1) ON CONFLICT(account_id,conversation) DO NOTHING",
      ).run(ensureTeamsAccount(db, accountKey), conversation);
    const available = db
      .prepare(
        `SELECT 1 AS ok FROM teams_conversations WHERE account_id=${TEAMS_ACCOUNT} AND conversation=? AND accessible=1`,
      )
      .get(accountKey, conversation);
    if (!available) throw new Error('teams-conversation-unavailable');
    db.prepare(`INSERT OR IGNORE INTO teams_import_choices(account_id,conversation) VALUES(${TEAMS_ACCOUNT},?)`).run(
      accountKey,
      conversation,
    );
  } else {
    db.prepare(`DELETE FROM teams_import_choices WHERE account_id=${TEAMS_ACCOUNT} AND conversation=?`).run(
      accountKey,
      conversation,
    );
  }
  return getTeamsImportSettings(db, accountKey);
}

/** Materialize the explicit Import all choice only while its generation and empty selection still match. */
export function selectDiscoveredTeams(db: Db, key: string, ids: string[], current: () => boolean) {
  db.transaction(() => {
    if (!current() || getTeamsImportSettings(db, key).selected.length) throw Error('teams-stale-selection');
    const add = db.prepare(
      `INSERT OR IGNORE INTO teams_import_choices(account_id,conversation) SELECT account_id,conversation FROM teams_conversations WHERE account_id=${TEAMS_ACCOUNT} AND conversation=? AND accessible=1`,
    );
    for (const id of ids) add.run(key, id);
  }).immediate();
}
