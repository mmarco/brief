import type { Db } from '../index';
import { readEmailDraft, requireEmailAccount } from './drafts';

/** Import lossiness is private preparation state and survives renderer/app restarts. */
export function readEmailImportIssues(db: Db, draftId: string): string[] {
  const row = db.prepare('SELECT issues_json FROM email_compose_import_issues WHERE draft_id=?').get(draftId) as
    { issues_json: string } | undefined;
  return row ? (JSON.parse(row.issues_json) as string[]) : [];
}

export function setEmailImportIssues(db: Db, draftId: string, revision: number, issues: readonly string[]): void {
  const draft = readEmailDraft(db, draftId);
  if (!draft || draft.state !== 'active' || draft.revision !== revision) throw new Error('email-compose-stale-draft');
  requireEmailAccount(db, draft);
  if (issues.length > 100 || issues.some((issue) => typeof issue !== 'string' || issue.length > 200))
    throw new Error('email-compose-invalid-import-issues');
  if (issues.length)
    db.prepare(
      'INSERT INTO email_compose_import_issues(draft_id,issues_json) VALUES(?,?) ON CONFLICT(draft_id) DO UPDATE SET issues_json=excluded.issues_json',
    ).run(draftId, JSON.stringify(issues));
  else db.prepare('DELETE FROM email_compose_import_issues WHERE draft_id=?').run(draftId);
}
