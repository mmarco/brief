/**
 * Test-only: Teams rows on the shared source model (unify-teams-shared-surfaces). Tests name a Teams account by its
 * Microsoft key, as the Teams reads do; these helpers find or create its source account and records.
 */
import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { putSourceRecord } from '../source/sourceRecords';
import { teamsMessageKey } from '../../source/payloads/teams';
import { ensureTeamsAccount } from '../teams/teamsSourceAccounts';
import { TeamsStore } from '../teams/store';
import type { TeamsBatch } from '../../source/teamsBatch';

/** The Teams source account of a work Microsoft account key, created when missing. */
export function teamsAccount(db: Db, accountKey: string): string {
  return ensureTeamsAccount(db, accountKey);
}

/** SQL for the Teams source account of a Microsoft key bound as one `?`. */
export const TEAMS_ACCOUNT_OF_KEY = "(SELECT id FROM source_accounts WHERE source='teams' AND account_key=?)";

/** One saved conversation, as the Teams store writes it. */
export function insertTeamsConversation(
  db: Db,
  accountKey: string,
  conversation: string,
  kind: 'direct' | 'group' | 'meeting' | 'channel',
  teamId: string | null,
  name: string,
  accessible = 1,
): void {
  db.prepare('INSERT INTO teams_conversations VALUES(?,?,?,?,?,?)').run(
    teamsAccount(db, accountKey),
    conversation,
    kind,
    teamId,
    name,
    accessible,
  );
}

/**
 * One saved message with its source record: live with `payload` (stored as given), or deleted when it is null.
 * Direction and the mention flag come from `payload.message` when it has them.
 */
export function insertTeamsMessage(
  db: Db,
  accountKey: string,
  conversation: string,
  message: string,
  parent: string | null,
  sentAt: number,
  revision: number,
  payload: string | null,
): string {
  const accountId = teamsAccount(db, accountKey);
  const id = randomUUID();
  putSourceRecord(db, {
    id,
    account_id: accountId,
    native_key: teamsMessageKey(conversation, message),
    kind: 'teams',
    revision: 1,
    input_hash: '',
    normalization_version: 0,
    payload_hash: '',
    state: payload === null ? 'deleted' : 'live',
  });
  const body =
    payload === null
      ? null
      : (JSON.parse(payload) as { message?: { own?: boolean; body?: string; mentionsSelf?: boolean } });
  db.prepare(
    `INSERT INTO teams_messages(record_id,account_id,conversation,message,parent,timestamp,revision,direction,mentions_self,
       context,normalized_title,normalized_body,normalized_preview,normalized_status,payload)
     VALUES(?,?,?,?,?,?,?,?,?,'work',NULL,?,?,?,?)`,
  ).run(
    id,
    accountId,
    conversation,
    message,
    parent,
    sentAt,
    revision,
    body?.message?.own === true ? 'outgoing' : 'incoming',
    body?.message?.mentionsSelf === true ? 1 : 0,
    body?.message?.body ?? '',
    body?.message?.body ?? '',
    body?.message?.body ? 'ok' : 'source-empty',
    payload,
  );
  return id;
}

/** The source record id of a saved Teams message. */
export function teamsRecordId(db: Db, accountKey: string, conversation: string, message: string): string {
  return db
    .prepare(
      `SELECT record_id FROM teams_messages WHERE account_id=${TEAMS_ACCOUNT_OF_KEY} AND conversation=? AND message=?`,
    )
    .pluck()
    .get(accountKey, conversation, message) as string;
}

type TeamsPage = Pick<TeamsBatch, 'conversations' | 'messages'> & Partial<Pick<TeamsBatch, 'accessLost'>>;
/**
 * One page through the real Teams store, for a work Microsoft account that is created when missing. Each call is its
 * own stream, so pages never depend on each other's checkpoints. Returns the Teams source account id.
 */
export function commitTeamsPage(db: Db, accountKey: string, page: TeamsPage): string {
  db.prepare("INSERT OR IGNORE INTO microsoft_accounts VALUES(?,?,?,'work',null,0,0)").run(
    accountKey,
    accountKey.split(':').at(-1) ?? accountKey,
    accountKey.split(':')[0] ?? accountKey,
  );
  db.prepare("INSERT OR IGNORE INTO browser_accounts VALUES('microsoft',?,'connected',null,0,0)").run(accountKey);
  new TeamsStore(db, accountKey).commit({ accountKey, stream: randomUUID(), previous: null, next: '1', ...page });
  return teamsAccount(db, accountKey);
}

/** One acquired Teams message with the defaults the tests do not care about. */
export function teamsTestMessage(
  conversation: string,
  id: string,
  sentAt: number,
  over: Partial<TeamsBatch['messages'][number]> = {},
): TeamsBatch['messages'][number] {
  return {
    conversation,
    id,
    sentAt,
    author: 'other',
    body: `message ${id}`,
    parent: null,
    revision: 1,
    deleted: false,
    mentions: [],
    files: [],
    reactions: [],
    ...over,
  };
}
