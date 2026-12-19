import type { Db } from '../index';
import { teamsScope } from './teamsReads';

export function teamsCitation(db: Db, id: string) {
  const row = db
    .prepare(
      `SELECT account_key account,account_id accountId,source_record_id recordId,conversation,message,parent,revision,payload,name FROM teams_visible_citations WHERE record_id=?`,
    )
    .get(id) as
    | {
        account: string;
        accountId: string;
        recordId: string;
        conversation: string;
        message: string;
        parent: string | null;
        revision: number;
        payload: string;
        name: string;
      }
    | undefined;
  if (!row || !teamsScope(db).some((a) => a.key === row.account)) return null;
  return row;
}

/**
 * The Ask citation of a held Teams record (unify-teams-shared-surfaces 7.2): its teams_citations ID, the one form that
 * saved answers hold and the Ask thread opens, and the Teams revision that the citation fences. Null for a record
 * without content (a deleted message) or of an account outside the mode.
 */
export function teamsCitationOfRecord(db: Db, recordId: string): { id: string; revision: number } | null {
  const row = db
    .prepare('SELECT record_id id,account_key account,revision FROM teams_visible_citations WHERE source_record_id=?')
    .get(recordId) as { id: string; account: string; revision: number } | undefined;
  if (!row || !teamsScope(db).some((a) => a.key === row.account)) return null;
  return { id: row.id, revision: row.revision };
}
