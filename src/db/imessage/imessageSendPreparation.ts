import type { Db } from '../index';
import type { ImessageDraftPreparation } from '../../shared/web/imessageSend';
import { validateImessagePreparation } from '../../shared/web/imessageCompose';

export function getImessagePreparation(db: Db, draftId: string, revision: number): ImessageDraftPreparation | null {
  const row = db
    .prepare('SELECT revision,preparation_json FROM imessage_draft_preparations WHERE draft_id=?')
    .get(draftId) as { revision: number; preparation_json: string } | undefined;
  if (!row || row.revision !== revision) return null;
  const preparation = JSON.parse(row.preparation_json) as ImessageDraftPreparation;
  validateImessagePreparation(preparation);
  return preparation;
}

export function writeImessagePreparation(db: Db, draftId: string, preparation: ImessageDraftPreparation): void {
  validateImessagePreparation(preparation);
  db.prepare(
    `INSERT INTO imessage_draft_preparations(draft_id,revision,preparation_json) VALUES(?,?,?)
    ON CONFLICT(draft_id) DO UPDATE SET revision=excluded.revision,preparation_json=excluded.preparation_json`,
  ).run(draftId, preparation.draftRevision, JSON.stringify(preparation));
}
