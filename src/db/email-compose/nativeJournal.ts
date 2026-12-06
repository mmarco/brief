import type { Db } from '../index';
import type { AppleBinding } from '../../connectors/apple-mail/mail-writer';
import type { MailReplacementStage } from '../../connectors/apple-mail/mail-writer';

export interface NativeJournalEntry {
  operationId: string;
  draftId: string;
  accountId: string;
  generation: number;
  localRevision: number;
  stage: MailReplacementStage;
  candidate: AppleBinding | null;
  predecessor: AppleBinding | null;
  movedBinding: AppleBinding | null;
  at: number;
}

const NEXT: Record<MailReplacementStage, readonly MailReplacementStage[]> = {
  prepared: ['candidate-created'],
  'candidate-created': ['candidate-verified'],
  'candidate-verified': ['predecessor-rechecked', 'committed'],
  'predecessor-rechecked': ['predecessor-retired'],
  'predecessor-retired': ['predecessor-restored', 'committed'],
  'predecessor-restored': [],
  committed: [],
};

const validBinding = (entry: NativeJournalEntry, binding: AppleBinding | null): boolean =>
  !binding ||
  (binding.provider === 'apple-mail' &&
    binding.accountId === entry.accountId &&
    binding.generation === entry.generation &&
    /^[1-9][0-9]{0,15}$/.test(binding.messageId) &&
    Boolean(binding.nativeAccountId && binding.storeEpoch && binding.mailboxId));

/** One immutable, operation-bound step is committed before the next native action. */
export function persistNativeJournal(db: Db, entry: NativeJournalEntry): void {
  db.transaction(() => {
    const operation = db
      .prepare(
        `SELECT o.id,o.state,o.local_revision,o.kind,d.account_id,d.generation,d.provider,d.state AS draft_state
      FROM email_compose_operations o JOIN email_compose_drafts d ON d.id=o.draft_id
      WHERE o.id=? AND o.draft_id=?`,
      )
      .get(entry.operationId, entry.draftId) as
      | {
          id: string;
          state: string;
          local_revision: number;
          kind: string;
          account_id: string;
          generation: number;
          provider: string;
          draft_state: string;
        }
      | undefined;
    if (
      !operation ||
      operation.state !== 'started' ||
      operation.kind !== 'save' ||
      operation.provider !== 'apple-mail' ||
      operation.draft_state !== 'active' ||
      operation.account_id !== entry.accountId ||
      operation.generation !== entry.generation ||
      operation.local_revision !== entry.localRevision ||
      !Number.isSafeInteger(entry.at) ||
      entry.at < 0 ||
      !validBinding(entry, entry.candidate) ||
      !validBinding(entry, entry.predecessor) ||
      !validBinding(entry, entry.movedBinding)
    )
      throw new Error('email-compose-native-journal-owner');
    const prior = db
      .prepare(
        'SELECT stage,candidate_json,predecessor_json FROM email_compose_native_journal WHERE operation_id=? ORDER BY id DESC LIMIT 1',
      )
      .get(entry.operationId) as
      { stage: MailReplacementStage; candidate_json: string | null; predecessor_json: string | null } | undefined;
    if ((!prior && entry.stage !== 'prepared') || (prior && !NEXT[prior.stage].includes(entry.stage)))
      throw new Error('email-compose-native-journal-stage');
    if (entry.stage === 'prepared' && entry.candidate) throw new Error('email-compose-native-journal-stage');
    if (entry.stage !== 'prepared' && !entry.candidate) throw new Error('email-compose-native-journal-stage');
    if (
      prior &&
      ((prior.predecessor_json !== JSON.stringify(entry.predecessor) &&
        !(prior.predecessor_json === null && entry.predecessor === null)) ||
        (prior.candidate_json !== null && prior.candidate_json !== JSON.stringify(entry.candidate)))
    )
      throw new Error('email-compose-native-journal-identity');
    if (
      entry.candidate &&
      entry.predecessor &&
      (entry.candidate.nativeAccountId !== entry.predecessor.nativeAccountId ||
        entry.candidate.storeEpoch !== entry.predecessor.storeEpoch ||
        entry.candidate.messageId === entry.predecessor.messageId)
    )
      throw new Error('email-compose-native-journal-identity');
    if (
      entry.movedBinding &&
      (!entry.predecessor ||
        !['predecessor-retired', 'predecessor-restored'].includes(entry.stage) ||
        entry.movedBinding.nativeAccountId !== entry.predecessor.nativeAccountId ||
        entry.movedBinding.storeEpoch !== entry.predecessor.storeEpoch)
    )
      throw new Error('email-compose-native-journal-identity');
    db.prepare(
      `INSERT INTO email_compose_native_journal
      (operation_id,draft_id,account_id,generation,local_revision,stage,candidate_json,predecessor_json,moved_binding_json,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      entry.operationId,
      entry.draftId,
      entry.accountId,
      entry.generation,
      entry.localRevision,
      entry.stage,
      entry.candidate ? JSON.stringify(entry.candidate) : null,
      entry.predecessor ? JSON.stringify(entry.predecessor) : null,
      entry.movedBinding ? JSON.stringify(entry.movedBinding) : null,
      entry.at,
    );
  }).immediate();
}

export function nativeJournalForOperation(db: Db, operationId: string): NativeJournalEntry[] {
  const rows = db
    .prepare('SELECT * FROM email_compose_native_journal WHERE operation_id=? ORDER BY id')
    .all(operationId) as Array<{
    operation_id: string;
    draft_id: string;
    account_id: string;
    generation: number;
    local_revision: number;
    stage: MailReplacementStage;
    candidate_json: string | null;
    predecessor_json: string | null;
    moved_binding_json: string | null;
    created_at: number;
  }>;
  return rows.map((row) => ({
    operationId: row.operation_id,
    draftId: row.draft_id,
    accountId: row.account_id,
    generation: row.generation,
    localRevision: row.local_revision,
    stage: row.stage,
    candidate: row.candidate_json ? (JSON.parse(row.candidate_json) as AppleBinding) : null,
    predecessor: row.predecessor_json ? (JSON.parse(row.predecessor_json) as AppleBinding) : null,
    movedBinding: row.moved_binding_json ? (JSON.parse(row.moved_binding_json) as AppleBinding) : null,
    at: row.created_at,
  }));
}
