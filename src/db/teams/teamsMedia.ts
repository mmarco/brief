import type { Db } from '../index';
import { TEAMS_ACCOUNT, teamsAccountOf } from './teamsAccountSql';
import { TeamsStore, decodeTeamsMessage } from './store';
export interface TeamsFileTarget {
  account: string;
  conversation: string;
  root: string | null;
  generation: number;
}
export function heldTeamsFile(db: Db, account: string, conversation: string, message: string, file: string) {
  const raw = db
    .prepare(
      `SELECT payload FROM teams_messages JOIN teams_conversations USING(account_id,conversation)
 WHERE account_id=${TEAMS_ACCOUNT} AND conversation=? AND message=? AND accessible=1 AND payload IS NOT NULL`,
    )
    .pluck()
    .get(account, conversation, message);
  if (typeof raw !== 'string') return null;
  const held = decodeTeamsMessage(raw);
  const matches = held.files.filter((entry) => entry.id === file);
  return matches.length === 1
    ? { account, conversation, message, file, parent: held.parent, name: matches[0]!.name, revision: held.revision }
    : null;
}

export function teamsUpload(db: Db, target: TeamsFileTarget, lookup: { digest: string } | { file: string }) {
  const condition = 'digest' in lookup ? 'digest=@value' : "json_extract(proof,'$.file')=@value";
  return db
    .prepare(
      `SELECT state,json_extract(proof,'$.file') id,json_extract(proof,'$.name') name FROM teams_attempts
 WHERE account_id=${teamsAccountOf('@account')} AND operation='upload' AND state!='refused' AND ${condition}
 AND json_extract(proof,'$.generation')=@generation AND json_extract(proof,'$.conversation')=@conversation
 AND json_extract(proof,'$.root') IS @root ORDER BY updated_at DESC LIMIT 1`,
    )
    .get({ ...target, value: 'digest' in lookup ? lookup.digest : lookup.file }) as
    { state: string; id: string | null; name: string } | undefined;
}

export function confirmTeamsUpload(db: Db, account: string, attempt: string, file: string, now: number) {
  db.transaction(() => {
    const result = db
      .prepare(
        `UPDATE teams_attempts SET proof=json_set(proof,'$.file',?) WHERE account_id=${TEAMS_ACCOUNT} AND id=? AND operation='upload' AND state='pending'`,
      )
      .run(file, account, attempt);
    if (!result.changes) throw Error('teams-upload-uncertain');
    new TeamsStore(db, account).settle(attempt, 'confirmed', now);
  }).immediate();
}
