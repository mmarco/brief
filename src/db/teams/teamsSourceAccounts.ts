/**
 * The Teams source account of each Microsoft work account (unify-teams-shared-surfaces D2). Enabled and generation
 * live in its `source_connections` row; the Teams import phase, last success and error live in `teams_account_state`,
 * because no shared column holds them. Outlook Mail of the same Microsoft account is a separate source account.
 */
import { removePriorityAnswersOfRecord } from '../inbox/priorityAnswers';
import type { Db } from '../index';
import { stmt } from '../statements';
import { ensureSourceAccount } from '../source/sourceAccounts';
import type { SourceRecord } from '../source/sourceRecords';
import { tombstoneRecords } from '../source/sourceRepositoryHelpers';
import { removeAccountStars } from '../stars/messageStarLifecycle';
import { teamsRepository } from './teamsRepository';
import { DEFAULT_BACKFILL_DAYS } from '../../shared/web/backfillWindow';
import { historyCoverage, historyStream, parseHistoryCursor } from '../../source/teamsHistoryStreams';
import type { TeamsSourceState } from '../../shared/web/teamsSource';
export type { TeamsSourceState } from '../../shared/web/teamsSource';

type Phase = Exclude<TeamsSourceState['state'], 'connected'> | 'complete';
type Row = {
  account_id: string;
  account_key: string;
  enabled: number;
  generation: number;
  phase: Phase | null;
  last_success_at: number | null;
  error_code: string | null;
};

const ROW_SQL = `SELECT a.id account_id,a.account_key,c.enabled,c.generation,s.phase,s.last_success_at,s.error_code
 FROM source_accounts a JOIN source_connections c ON c.account_id=a.id
 LEFT JOIN teams_account_state s ON s.account_id=a.id WHERE a.source='teams'`;

/** The Teams source account of a Microsoft account key, if Teams ever held anything for it. */
export function teamsAccountId(db: Db, accountKey: string): string | undefined {
  return stmt(db, "SELECT id FROM source_accounts WHERE source='teams' AND account_key=?").pluck().get(accountKey) as
    string | undefined;
}

/**
 * The Teams source account of a held Microsoft account, created (disabled) on first use, as Outlook Mail does. Connect
 * requires a work account; the store keeps what a page delivered for any held account, as it did before migration
 * 127, and the Teams reads show only work accounts.
 */
export function ensureTeamsAccount(db: Db, accountKey: string): string {
  const existing = teamsAccountId(db, accountKey);
  if (existing !== undefined) return existing;
  const address = stmt(db, 'SELECT address FROM microsoft_accounts WHERE account_key=?').pluck().get(accountKey) as
    string | undefined;
  if (address === undefined) throw new Error('teams-microsoft-account-required');
  return ensureSourceAccount(db, 'teams', accountKey, address).id;
}

const DAY = 86_400_000;

/**
 * The selected conversations that Brief can still read, and how many of them are complete for the import window that
 * starts `windowDays` before `now`: the selection rule of the history worker (`historyCoverage`).
 */
function coverage(db: Db, accountId: string, now: number): { selectedCount: number; completeCount: number } {
  const rows = stmt(
    db,
    `SELECT i.conversation,c.accessible,k.cursor FROM teams_import_choices i JOIN teams_conversations c
    ON c.account_id=i.account_id AND c.conversation=i.conversation
    LEFT JOIN teams_checkpoints k ON k.account_id=i.account_id AND k.stream=('${historyStream('')}' || i.conversation)
    WHERE i.account_id=?`,
  ).all(accountId) as Array<{ conversation: string; accessible: number; cursor: string | null }>;
  const days = stmt(db, 'SELECT window_days FROM teams_import_settings WHERE account_id=?').pluck().get(accountId) as
    number | undefined;
  const windowStart = now - (days ?? DEFAULT_BACKFILL_DAYS) * DAY;
  const { selectedCount, completeCount } = historyCoverage(
    rows.map((row) => ({
      id: row.conversation,
      accessible: row.accessible === 1,
      cursor: parseHistoryCursor(row.cursor),
    })),
    windowStart,
  );
  return { selectedCount, completeCount };
}

function counts(db: Db, accountId: string | undefined, now: number) {
  if (accountId === undefined)
    return { conversationCount: 0, messageCount: 0, selectedCount: 0, completeCount: 0, historyReady: false };
  const conversationCount = stmt(db, 'SELECT COUNT(*) FROM teams_conversations WHERE account_id=?')
    .pluck()
    .get(accountId) as number;
  const messageCount = stmt(db, 'SELECT COUNT(*) FROM teams_messages WHERE account_id=? AND payload IS NOT NULL')
    .pluck()
    .get(accountId) as number;
  return { conversationCount, messageCount, ...coverage(db, accountId, now), historyReady: false };
}

function rowState(db: Db, row: Row, now: number): TeamsSourceState {
  const phase = row.phase ?? 'off';
  return {
    accountKey: row.account_key,
    state: phase === 'complete' ? 'connected' : phase,
    generation: row.generation,
    enabled: !!row.enabled,
    lastSuccessAt: row.last_success_at,
    errorCode: row.error_code,
    ...counts(db, row.account_id, now),
  };
}

/** The Teams source state of 1 Microsoft account. `now` sets the start of the import window for the complete count. */
export function teamsSourceState(db: Db, accountKey: string, now: number = Date.now()): TeamsSourceState {
  const row = stmt(db, `${ROW_SQL} AND a.account_key=?`).get(accountKey) as Row | undefined;
  if (row) return rowState(db, row, now);
  return {
    accountKey,
    state: 'off',
    generation: 0,
    enabled: false,
    lastSuccessAt: null,
    errorCode: null,
    ...counts(db, undefined, now),
  };
}

export function enabledTeamsSourceStates(db: Db, now: number = Date.now()): TeamsSourceState[] {
  return (stmt(db, `${ROW_SQL} AND c.enabled=1 AND s.phase IS NOT NULL ORDER BY a.account_key`).all() as Row[]).map(
    (row) => rowState(db, row, now),
  );
}

/**
 * True when a Microsoft account other than `accountKey` has Teams turned on. All Microsoft accounts share Brief's 1
 * browser profile, so a cold clear of the Teams client stores would also empty that account's Teams store
 * (import-full-teams-history, design decision 9).
 */
export function otherTeamsAccountEnabled(db: Db, accountKey: string): boolean {
  return !!stmt(db, `${ROW_SQL} AND c.enabled=1 AND a.account_key<>?`).get(accountKey);
}

export function teamsSourceGenerationCurrent(db: Db, accountKey: string, generation: number): boolean {
  return !!stmt(db, `${ROW_SQL} AND a.account_key=? AND c.generation=? AND c.enabled=1`).get(accountKey, generation);
}

function setPhase(db: Db, accountId: string, phase: Phase, errorCode: string | null = null): void {
  stmt(
    db,
    `INSERT INTO teams_account_state(account_id,phase,error_code) VALUES(?,?,?)
     ON CONFLICT(account_id) DO UPDATE SET phase=excluded.phase,error_code=excluded.error_code`,
  ).run(accountId, phase, errorCode);
}

export function connectTeamsAccount(db: Db, accountKey: string): TeamsSourceState {
  const account = stmt(db, 'SELECT account_type FROM microsoft_accounts WHERE account_key=?').get(accountKey) as
    { account_type: string } | undefined;
  if (account?.account_type !== 'work') throw new Error('teams-work-account-required');
  db.transaction(() => {
    const id = ensureTeamsAccount(db, accountKey);
    stmt(db, 'UPDATE source_connections SET enabled=1,generation=generation+1 WHERE account_id=?').run(id);
    setPhase(db, id, 'importing');
  }).immediate();
  return teamsSourceState(db, accountKey);
}

export function pauseTeamsAccount(db: Db, accountKey: string): TeamsSourceState {
  const id = teamsAccountId(db, accountKey);
  if (id !== undefined)
    db.transaction(() => {
      const paused = stmt(
        db,
        'UPDATE source_connections SET enabled=0,generation=generation+1 WHERE account_id=? AND enabled=1',
      ).run(id).changes;
      if (paused) stmt(db, "UPDATE teams_account_state SET phase='paused' WHERE account_id=?").run(id);
    }).immediate();
  return teamsSourceState(db, accountKey);
}

const CURRENT = `account_id=(SELECT a.id FROM source_accounts a JOIN source_connections c ON c.account_id=a.id
 WHERE a.source='teams' AND a.account_key=? AND c.enabled=1 AND c.generation=?)`;

export function finishTeamsAccount(db: Db, accountKey: string, generation: number, now: number): boolean {
  return !!stmt(
    db,
    `UPDATE teams_account_state SET phase='complete',last_success_at=?,error_code=NULL WHERE ${CURRENT}`,
  ).run(now, accountKey, generation).changes;
}

export function failTeamsAccount(db: Db, accountKey: string, generation: number, code: string): boolean {
  return !!stmt(db, `UPDATE teams_account_state SET phase='interrupted',error_code=? WHERE ${CURRENT}`).run(
    code,
    accountKey,
    generation,
  ).changes;
}

export function disconnectTeamsAccount(db: Db, accountKey: string, retention: 'keep' | 'delete'): TeamsSourceState {
  const existing = teamsSourceState(db, accountKey);
  const id = teamsAccountId(db, accountKey);
  if (existing.state === 'off' || id === undefined) throw new Error('teams-account-not-connected');
  db.transaction(() => {
    stmt(db, 'UPDATE source_connections SET enabled=0,generation=generation+1 WHERE account_id=?').run(id);
    setPhase(db, id, 'disconnected-retained');
    if (retention === 'delete') {
      const generation = stmt(db, 'SELECT generation FROM source_connections WHERE account_id=?')
        .pluck()
        .get(id) as number;
      const records = stmt(db, "SELECT * FROM source_records WHERE account_id=? AND state='live'").all(
        id,
      ) as SourceRecord[];
      // Each record leaves the Teams tables and stays a registry tombstone, as every source's account Delete does.
      tombstoneRecords(db, teamsRepository, records, generation);
      stmt(db, 'DELETE FROM teams_citations WHERE record_id IN (SELECT id FROM source_records WHERE account_id=?)').run(
        id,
      );
      // The model's priority answers and decisions of the account's records (migration 128 moved them to the shared
      // tables), as every source's account Delete removes them before its registry tombstones remain.
      for (const recordId of stmt(db, 'SELECT id FROM source_records WHERE account_id=?').pluck().all(id) as string[])
        removePriorityAnswersOfRecord(db, recordId);
      // Conversation children include messages, members, choices, private-channel evidence and attention rules.
      stmt(db, 'DELETE FROM teams_messages WHERE account_id=?').run(id);
      stmt(db, 'DELETE FROM teams_conversations WHERE account_id=?').run(id);
      stmt(db, 'DELETE FROM teams_checkpoints WHERE account_id=?').run(id);
      stmt(db, 'DELETE FROM teams_attempts WHERE account_id=?').run(id);
      stmt(db, 'DELETE FROM teams_import_settings WHERE account_id=?').run(id);
      // The local choices that live in the shared tables.
      stmt(db, "DELETE FROM chat_favorites WHERE account_id=? AND kind='conversation'").run(id);
      stmt(db, 'DELETE FROM chat_drafts WHERE account_id=?').run(id);
      stmt(db, 'DELETE FROM chat_follow_overrides WHERE account_id=?').run(id);
      removeAccountStars(db, id);
      // Keep the account and its generation as the tombstone, so a late worker cannot match a new Connect.
      stmt(db, "UPDATE teams_account_state SET phase='off',last_success_at=NULL WHERE account_id=?").run(id);
    }
  }).immediate();
  return teamsSourceState(db, accountKey);
}
