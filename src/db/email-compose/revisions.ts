import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { validateProviderBinding, type ProviderDraftSnapshot } from '../../shared/node/emailComposeProvider';
import { readEmailDraft, requireEmailAccount } from './drafts';
import { privateSnapshot, type EmailRevision, type PrivateProviderSnapshot, type RevisionStage } from './types';

type RevisionRow = {
  id: string;
  draft_id: string;
  operation_id: string;
  local_revision: number;
  stage: RevisionStage;
  snapshot_json: string;
  predecessor_json: string | null;
  created_at: number;
  updated_at: number;
};
const stages: RevisionStage[] = [
  'prepared',
  'candidate-created',
  'candidate-verified',
  'predecessor-rechecked',
  'predecessor-retired',
  'committed',
];
export function readEmailRevision(db: Db, draftId: string, id: string | null): EmailRevision | null {
  const row = db
    .prepare('SELECT * FROM email_compose_provider_revisions WHERE draft_id=? AND id=?')
    .get(draftId, id) as RevisionRow | undefined;
  return row ? revisionFromRow(row) : null;
}
function revisionFromRow(row: RevisionRow): EmailRevision {
  return {
    id: row.id,
    draftId: row.draft_id,
    operationId: row.operation_id,
    localRevision: row.local_revision,
    stage: row.stage,
    snapshot: JSON.parse(row.snapshot_json) as PrivateProviderSnapshot,
    predecessor: row.predecessor_json ? (JSON.parse(row.predecessor_json) as PrivateProviderSnapshot) : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
export function readEmailRevisions(db: Db, draftId: string): EmailRevision[] {
  return (
    db
      .prepare('SELECT * FROM email_compose_provider_revisions WHERE draft_id=? ORDER BY created_at,id')
      .all(draftId) as RevisionRow[]
  ).map((row) => ({
    id: row.id,
    draftId: row.draft_id,
    operationId: row.operation_id,
    localRevision: row.local_revision,
    stage: row.stage,
    snapshot: JSON.parse(row.snapshot_json) as PrivateProviderSnapshot,
    predecessor: row.predecessor_json ? (JSON.parse(row.predecessor_json) as PrivateProviderSnapshot) : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}
export function recordProviderRevision(
  db: Db,
  input: {
    draftId: string;
    operationId: string;
    localRevision: number;
    snapshot: ProviderDraftSnapshot | PrivateProviderSnapshot;
    predecessor?: ProviderDraftSnapshot | PrivateProviderSnapshot;
    stage: RevisionStage;
    now: number;
  },
): void {
  db.transaction(() => {
    const draft = readEmailDraft(db, input.draftId);
    if (!draft || draft.state !== 'active') throw new Error('email-compose-draft-gone');
    requireEmailAccount(db, draft);
    const binding = validateProviderBinding(draft, input.snapshot.binding);
    if (!binding.ok) throw new Error(binding.code);
    if (
      input.localRevision < 1 ||
      input.localRevision > draft.revision ||
      input.snapshot.revision.provider !== draft.provider
    )
      throw new Error('email-compose-invalid-revision');
    if (input.predecessor) {
      const predecessor = validateProviderBinding(draft, input.predecessor.binding);
      if (!predecessor.ok) throw new Error(predecessor.code);
    }
    const previous = db
      .prepare('SELECT * FROM email_compose_provider_revisions WHERE draft_id=? AND operation_id=?')
      .get(draft.id, input.operationId) as RevisionRow | undefined;
    if (
      previous &&
      (previous.local_revision !== input.localRevision || stages.indexOf(previous.stage) > stages.indexOf(input.stage))
    )
      throw new Error('email-compose-invalid-stage');
    const id = previous?.id ?? randomUUID();
    const snapshot = JSON.stringify(privateSnapshot(input.snapshot));
    if (previous && previous.stage !== 'prepared' && previous.stage !== 'committed') {
      const held = JSON.parse(previous.snapshot_json) as PrivateProviderSnapshot;
      if (JSON.stringify(held.binding) !== JSON.stringify(input.snapshot.binding)) {
        throw new Error('email-compose-candidate-changed');
      }
    }
    if (previous?.stage === 'committed' && previous.snapshot_json !== snapshot)
      throw new Error('email-compose-immutable-revision');
    db.prepare(
      `INSERT INTO email_compose_provider_revisions(id,draft_id,operation_id,local_revision,stage,snapshot_json,predecessor_json,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(draft_id,operation_id) DO UPDATE SET stage=excluded.stage,snapshot_json=excluded.snapshot_json,updated_at=excluded.updated_at`,
    ).run(
      id,
      draft.id,
      input.operationId,
      input.localRevision,
      input.stage,
      snapshot,
      input.predecessor ? JSON.stringify(privateSnapshot(input.predecessor)) : null,
      input.now,
      input.now,
    );
    if (input.stage === 'committed' && (draft.providerSavedRevision ?? 0) <= input.localRevision) {
      db.prepare('UPDATE email_compose_drafts SET provider_saved_revision=?,provider_revision_id=? WHERE id=?').run(
        input.localRevision,
        id,
        draft.id,
      );
    }
  })();
}
