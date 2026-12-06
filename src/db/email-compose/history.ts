import type { Db } from '../index';
import type { ComposeFields } from '../../shared/web/emailCompose';

type HistoryRow = { draft_id: string; revision: number; fields_json: string; created_at: number };
export type EmailHistoryRevision = { draftId: string; revision: number; fields: ComposeFields; createdAt: number };
const fromRow = (row: HistoryRow): EmailHistoryRevision => ({
  draftId: row.draft_id,
  revision: row.revision,
  fields: JSON.parse(row.fields_json) as ComposeFields,
  createdAt: row.created_at,
});
export function readEmailHistoryRevision(db: Db, draftId: string, revision: number): EmailHistoryRevision | null {
  const row = db
    .prepare('SELECT * FROM email_compose_local_revisions WHERE draft_id=? AND revision=?')
    .get(draftId, revision) as HistoryRow | undefined;
  return row ? fromRow(row) : null;
}
export function readEmailHistory(
  db: Db,
  draftId: string,
  cursor?: string,
  limit = 25,
): { items: EmailHistoryRevision[]; nextCursor: string | null } {
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error('email-compose-invalid-limit');
  let before: number | null = null;
  if (cursor) {
    const separator = cursor.lastIndexOf(':');
    if (separator < 1 || cursor.slice(0, separator) !== draftId || !/^[1-9][0-9]*$/.test(cursor.slice(separator + 1)))
      throw new Error('email-compose-cursor-scope');
    before = Number(cursor.slice(separator + 1));
    if (!Number.isSafeInteger(before)) throw new Error('email-compose-cursor-scope');
  }
  const rows = db
    .prepare(
      `SELECT h.* FROM email_compose_local_revisions h
    JOIN email_compose_drafts d ON d.id=h.draft_id JOIN source_connections c ON c.account_id=d.account_id
    WHERE h.draft_id=? AND c.phase<>'deleting' AND (? IS NULL OR h.revision<?) ORDER BY h.revision DESC LIMIT ?`,
    )
    .all(draftId, before, before, limit + 1) as HistoryRow[];
  const items = rows.slice(0, limit).map(fromRow),
    last = items.at(-1);
  return { items, nextCursor: rows.length > limit && last ? `${draftId}:${last.revision}` : null };
}
