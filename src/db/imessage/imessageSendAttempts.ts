/** Private, revision-bound Messages delivery journal. Never a source record. */
import { createHash, randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { getSourceConnection, getSourceAccount } from '../source/sourceAccounts';
import { validateImessageSnapshot } from '../../shared/web/imessageCompose';
import type {
  ImessageBatch,
  ImessageFrozenFile,
  ImessagePartState,
  ImessageSendPart,
  ImessageSendSnapshot,
  ImessageSendTarget,
} from '../../shared/web/imessageSend';

/**
 * The part states after which Brief never dispatches the part again: Messages took it (`accepted`, `observed`, as
 * `completeImessageDraftIfAccepted` counts a batch complete) or the user cancelled it. A `failed-before-dispatch` part
 * can be claimed again, and an `uncertain` part can be repeated. A part with a successor is replaced by that
 * successor. The live profile step of the personal test profiles reads this set.
 */
export const IMESSAGE_PART_FINAL_STATES: readonly ImessagePartState[] = ['accepted', 'observed', 'cancelled'];

interface BatchRow {
  id: string;
  account_id: string;
  draft_id: string;
  draft_revision: number;
  account_generation: number;
  store_identity: string;
  snapshot_json: string;
  snapshot_digest: string;
  created_at: number;
}
interface PartRow {
  id: string;
  batch_id: string;
  part_index: number;
  predecessor_id: string | null;
  kind: 'text' | 'file';
  part_json: string;
  state: ImessageSendPart['state'];
  native_guid: string | null;
  native_row_id: number | null;
  error_code: string | null;
  created_at: number;
  updated_at: number;
}
interface AuthorizationRow {
  id: string;
  part_id: string;
  state: string;
}

export interface ImessageStoreBinding {
  accountId: string;
  accountGeneration: number;
  storeIdentity: string;
}
export interface ImessageAuthorizedPart {
  id: string;
  batchId: string;
  accountId: string;
  draftId: string;
  revision: number;
  kind: 'text' | 'file';
  service: ImessageSendSnapshot['service'];
  target: ImessageSendTarget;
  text: string | null;
  file: ImessageFrozenFile | null;
  nativeWitness: { guid: string; rowId: number | null } | null;
  claimedAt: number;
}
export type ImessagePartOutcome =
  | { kind: 'accepted'; nativeGuid?: string | null; nativeRowId?: number | null }
  | { kind: 'failed-before-dispatch'; errorCode: string }
  | { kind: 'uncertain'; errorCode: string };

const digest = (value: string): string => createHash('sha256').update(value).digest('hex');
const batchRow = (db: Db, id: string): BatchRow | null =>
  (db.prepare('SELECT * FROM imessage_send_batches WHERE id=?').get(id) as BatchRow | undefined) ?? null;
const partRow = (db: Db, id: string): PartRow | null =>
  (db.prepare('SELECT * FROM imessage_send_parts WHERE id=?').get(id) as PartRow | undefined) ?? null;

function activeAuthorization(db: Db, id: string): string | null {
  return (
    (db.prepare("SELECT id FROM imessage_send_authorizations WHERE part_id=? AND state='prepared'").pluck().get(id) as
      string | undefined) ?? null
  );
}
function viewPart(row: PartRow): ImessageSendPart {
  const part = JSON.parse(row.part_json) as { file: ImessageFrozenFile | null };
  return {
    id: row.id,
    batchId: row.batch_id,
    index: row.part_index,
    kind: row.kind,
    state: row.state,
    predecessorId: row.predecessor_id,
    nativeGuid: row.native_guid,
    nativeRowId: row.native_row_id,
    errorCode: row.error_code,
    file: part.file,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
export function getImessagePart(db: Db, id: string): ImessageSendPart | null {
  const row = partRow(db, id);
  return row ? viewPart(row) : null;
}
export function getImessageBatch(db: Db, accountId: string, id: string): ImessageBatch | null {
  const row = batchRow(db, id);
  if (!row || row.account_id !== accountId) return null;
  const snapshot = JSON.parse(row.snapshot_json) as ImessageSendSnapshot;
  const parts = db
    .prepare('SELECT * FROM imessage_send_parts WHERE batch_id=? ORDER BY part_index,created_at,id')
    .all(id) as PartRow[];
  return {
    id,
    accountId,
    draftId: row.draft_id,
    revision: row.draft_revision,
    service: snapshot.service,
    target: snapshot.target,
    body: snapshot.body,
    files: snapshot.files,
    createdAt: row.created_at,
    parts: parts.map((part) => viewPart(part)),
  };
}

/** Duplicate Send can recover its accepted batch after the origin draft was cleared. */
export function imessageAcceptedBatch(db: Db, draftId: string, revision: number): ImessageBatch | null {
  const row = db
    .prepare(
      `SELECT id,account_id FROM imessage_send_batches
    WHERE draft_id=? AND draft_revision=? LIMIT 1`,
    )
    .get(draftId, revision) as { id: string; account_id: string } | undefined;
  return row ? getImessageBatch(db, row.account_id, row.id) : null;
}

function assertBinding(db: Db, snapshot: ImessageSendSnapshot, binding: ImessageStoreBinding): void {
  if (
    snapshot.accountId !== binding.accountId ||
    snapshot.accountGeneration !== binding.accountGeneration ||
    snapshot.storeIdentity !== binding.storeIdentity
  )
    throw new Error('imessage-store-changed');
  const account = getSourceAccount(db, binding.accountId);
  const connection = getSourceConnection(db, binding.accountId);
  if (
    account.source !== 'imessage' ||
    connection.generation !== binding.accountGeneration ||
    connection.phase !== 'idle' ||
    connection.enabled !== 1
  )
    throw new Error('imessage-account-unavailable');
}
export function validateImessageStoreBinding(db: Db, binding: ImessageStoreBinding): void {
  const account = getSourceAccount(db, binding.accountId);
  const connection = getSourceConnection(db, binding.accountId);
  if (
    account.source !== 'imessage' ||
    connection.generation !== binding.accountGeneration ||
    connection.phase !== 'idle' ||
    connection.enabled !== 1 ||
    !binding.storeIdentity
  )
    throw new Error('imessage-account-unavailable');
}

/** Called only after main has checked saved draft, exact destination and inspected files. */
export function acceptImessageBatch(db: Db, snapshot: ImessageSendSnapshot, now: number): ImessageBatch {
  validateImessageSnapshot(snapshot);
  validateImessageStoreBinding(db, snapshot);
  const encoded = JSON.stringify(snapshot),
    hash = digest(encoded);
  const id = db
    .transaction(() => {
      const existing = db
        .prepare(
          'SELECT id,snapshot_digest FROM imessage_send_batches WHERE account_id=? AND draft_id=? AND draft_revision=?',
        )
        .get(snapshot.accountId, snapshot.draftId, snapshot.revision) as
        { id: string; snapshot_digest: string } | undefined;
      if (existing) {
        if (existing.snapshot_digest !== hash) throw new Error('imessage-batch-conflict');
        return existing.id;
      }
      const batchId = randomUUID();
      db.prepare(
        `INSERT INTO imessage_send_batches
      (id,account_id,draft_id,draft_revision,account_generation,store_identity,snapshot_json,snapshot_digest,body_digest,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        batchId,
        snapshot.accountId,
        snapshot.draftId,
        snapshot.revision,
        snapshot.accountGeneration,
        snapshot.storeIdentity,
        encoded,
        hash,
        digest(snapshot.body),
        now,
      );
      const insert = db.prepare(`INSERT INTO imessage_send_parts
      (id,batch_id,part_index,kind,part_json,state,created_at,updated_at)
      VALUES(?,?,?,?,?,'prepared',?,?)`);
      let index = 0;
      if (snapshot.body)
        insert.run(
          randomUUID(),
          batchId,
          index++,
          'text',
          JSON.stringify({ text: snapshot.body, file: null }),
          now,
          now,
        );
      for (const file of snapshot.files)
        insert.run(randomUUID(), batchId, index++, 'file', JSON.stringify({ text: null, file }), now, now);
      return batchId;
    })
    .immediate();
  return getImessageBatch(db, snapshot.accountId, id)!;
}

export type ImessageSendActionKind = 'send-remaining' | 'retry' | 'repeat-uncertain' | 'cancel';
export function authorizeImessageParts(
  db: Db,
  batchId: string,
  action: ImessageSendActionKind,
  requestId: string,
  now: number,
  partId?: string,
): ImessageBatch {
  if (!requestId || requestId.length > 128) throw new Error('imessage-request-invalid');
  const row = batchRow(db, batchId);
  if (!row) throw new Error('imessage-batch-missing');
  db.transaction(() => {
    const repeated = db
      .prepare('SELECT action,part_id FROM imessage_send_requests WHERE batch_id=? AND request_id=?')
      .get(batchId, requestId) as { action: string; part_id: string | null } | undefined;
    if (repeated) {
      if (repeated.action !== action || repeated.part_id !== (partId ?? null))
        throw new Error('imessage-request-conflict');
      return;
    }
    const snapshot = JSON.parse(row.snapshot_json) as ImessageSendSnapshot;
    assertBinding(db, snapshot, snapshot);
    const latest = db
      .prepare(
        `SELECT p.* FROM imessage_send_parts p WHERE p.batch_id=? AND NOT EXISTS
      (SELECT 1 FROM imessage_send_parts child WHERE child.predecessor_id=p.id) ORDER BY p.part_index`,
      )
      .all(batchId) as PartRow[];
    const chosen =
      action === 'send-remaining' || (action === 'cancel' && !partId)
        ? latest.filter((part) => part.state === 'prepared' || part.state === 'failed-before-dispatch')
        : latest.filter((part) => part.id === partId);
    if (action !== 'send-remaining' && !(action === 'cancel' && !partId) && chosen.length !== 1)
      throw new Error('imessage-part-missing');
    for (const part of chosen) {
      if (action === 'cancel') {
        if (part.state !== 'prepared' && part.state !== 'failed-before-dispatch')
          throw new Error('imessage-part-not-cancellable');
        db.prepare("UPDATE imessage_send_authorizations SET state='expired' WHERE part_id=? AND state='prepared'").run(
          part.id,
        );
        db.prepare("UPDATE imessage_send_parts SET state='cancelled',updated_at=? WHERE id=?").run(now, part.id);
        continue;
      }
      let target = part;
      if (action === 'repeat-uncertain') {
        if (part.state !== 'uncertain') throw new Error('imessage-part-not-uncertain');
        const successorId = randomUUID();
        db.prepare(
          `INSERT INTO imessage_send_parts
          (id,batch_id,part_index,predecessor_id,kind,part_json,state,created_at,updated_at)
          VALUES(?,?,?,?,?,?,'prepared',?,?)`,
        ).run(successorId, batchId, part.part_index, part.id, part.kind, part.part_json, now, now);
        target = partRow(db, successorId)!;
        db.prepare(
          `INSERT INTO imessage_send_file_leases
          (part_id,file_id,account_id,relative_path,filename,bytes,digest,expected_device,expected_inode)
          SELECT ?,file_id,account_id,relative_path,filename,bytes,digest,expected_device,expected_inode
          FROM imessage_send_file_leases WHERE part_id=?`,
        ).run(successorId, part.id);
      } else if (action === 'retry' && part.state !== 'failed-before-dispatch') {
        throw new Error('imessage-part-not-retryable');
      }
      if (activeAuthorization(db, target.id)) continue;
      const ordinal = db
        .prepare('SELECT coalesce(max(ordinal),0)+1 FROM imessage_send_authorizations WHERE part_id=?')
        .pluck()
        .get(target.id) as number;
      db.prepare(
        "INSERT INTO imessage_send_authorizations(id,part_id,ordinal,state,created_at) VALUES(?,?,?,'prepared',?)",
      ).run(randomUUID(), target.id, ordinal, now);
    }
    db.prepare(
      'INSERT INTO imessage_send_requests(batch_id,request_id,action,part_id,created_at) VALUES(?,?,?,?,?)',
    ).run(batchId, requestId, action, partId ?? null, now);
  }).immediate();
  return getImessageBatch(db, row.account_id, batchId)!;
}

export function imessagePreparedAuthorization(db: Db, partId: string): string | null {
  return activeAuthorization(db, partId);
}
/** Read-only preflight facts; checking never claims or dispatches. */
export function imessagePartAuthority(db: Db, partId: string): Omit<ImessageAuthorizedPart, 'claimedAt'> | null {
  const part = partRow(db, partId);
  if (!part) return null;
  const batch = batchRow(db, part.batch_id);
  if (!batch) return null;
  const snapshot = JSON.parse(batch.snapshot_json) as ImessageSendSnapshot;
  const payload = JSON.parse(part.part_json) as { text: string | null; file: ImessageFrozenFile | null };
  return {
    id: partId,
    batchId: batch.id,
    accountId: batch.account_id,
    draftId: batch.draft_id,
    revision: batch.draft_revision,
    kind: part.kind,
    service: snapshot.service,
    target: snapshot.target,
    text: payload.text,
    file: payload.file,
    nativeWitness:
      snapshot.target.kind === 'conversation' ? { guid: snapshot.target.guid, rowId: snapshot.target.rowId } : null,
  };
}
export function claimImessagePart(
  db: Db,
  partId: string,
  authorizationId: string,
  binding: ImessageStoreBinding,
  now: number,
): ImessageAuthorizedPart {
  return db
    .transaction(() => {
      const part = partRow(db, partId);
      if (!part || !['prepared', 'failed-before-dispatch'].includes(part.state))
        throw new Error('imessage-part-not-claimable');
      const batch = batchRow(db, part.batch_id)!;
      const snapshot = JSON.parse(batch.snapshot_json) as ImessageSendSnapshot;
      assertBinding(db, snapshot, binding);
      const auth = db
        .prepare("SELECT * FROM imessage_send_authorizations WHERE id=? AND part_id=? AND state='prepared'")
        .get(authorizationId, partId) as AuthorizationRow | undefined;
      if (!auth) throw new Error('imessage-authorization-consumed');
      db.prepare("UPDATE imessage_send_authorizations SET state='claimed',claimed_at=? WHERE id=?").run(
        now,
        authorizationId,
      );
      db.prepare("UPDATE imessage_send_parts SET state='dispatching',error_code=NULL,updated_at=? WHERE id=?").run(
        now,
        partId,
      );
      const payload = JSON.parse(part.part_json) as { text: string | null; file: ImessageFrozenFile | null };
      return {
        id: partId,
        batchId: batch.id,
        accountId: batch.account_id,
        draftId: batch.draft_id,
        revision: batch.draft_revision,
        kind: part.kind,
        service: snapshot.service,
        target: snapshot.target,
        text: payload.text,
        file: payload.file,
        nativeWitness:
          snapshot.target.kind === 'conversation' ? { guid: snapshot.target.guid, rowId: snapshot.target.rowId } : null,
        claimedAt: now,
      };
    })
    .immediate();
}

export function settleImessagePart(
  db: Db,
  partId: string,
  outcome: ImessagePartOutcome,
  now: number,
): ImessageSendPart {
  return db
    .transaction(() => {
      const part = partRow(db, partId);
      if (!part || part.state !== 'dispatching') throw new Error('imessage-part-not-dispatching');
      const batch = batchRow(db, part.batch_id)!;
      const snapshot = JSON.parse(batch.snapshot_json) as ImessageSendSnapshot;
      const account = getSourceAccount(db, batch.account_id);
      const connection = getSourceConnection(db, batch.account_id);
      if (
        account.source !== 'imessage' ||
        connection.generation !== snapshot.accountGeneration ||
        connection.phase === 'deleting'
      )
        throw new Error('imessage-account-unavailable');
      if (outcome.kind === 'accepted') {
        if (outcome.nativeGuid && (outcome.nativeGuid.length > 512 || /[\u0000-\u001f\u007f]/.test(outcome.nativeGuid)))
          throw new Error('imessage-receipt-invalid');
        db.prepare(
          `UPDATE imessage_send_parts SET state='accepted',native_guid=?,native_row_id=?,updated_at=? WHERE id=?`,
        ).run(outcome.nativeGuid ?? null, outcome.nativeRowId ?? null, now, partId);
      } else {
        if (!/^[a-z0-9-]{1,80}$/.test(outcome.errorCode)) throw new Error('imessage-error-invalid');
        db.prepare('UPDATE imessage_send_parts SET state=?,error_code=?,updated_at=? WHERE id=?').run(
          outcome.kind,
          outcome.errorCode,
          now,
          partId,
        );
      }
      db.prepare("UPDATE imessage_send_authorizations SET state='settled' WHERE part_id=? AND state='claimed'").run(
        partId,
      );
      return getImessagePart(db, partId)!;
    })
    .immediate();
}

export function markImessageObserved(db: Db, partId: string, nativeGuid: string, now: number): ImessageSendPart {
  return db
    .transaction(() => {
      const part = partRow(db, partId);
      if (!part || part.state !== 'accepted' || !part.native_guid || part.native_guid !== nativeGuid)
        throw new Error('imessage-observation-unproven');
      db.prepare("UPDATE imessage_send_parts SET state='observed',updated_at=? WHERE id=?").run(now, partId);
      return getImessagePart(db, partId)!;
    })
    .immediate();
}

/** An accepted batch clears only the exact saved revision it sent. */
export function completeImessageDraftIfAccepted(db: Db, batchId: string): boolean {
  return db
    .transaction(() => {
      const batch = batchRow(db, batchId);
      if (!batch) return false;
      const incomplete = db
        .prepare(
          `SELECT 1 FROM imessage_send_parts p WHERE p.batch_id=?
      AND NOT EXISTS (SELECT 1 FROM imessage_send_parts child WHERE child.predecessor_id=p.id)
      AND p.state NOT IN ('accepted','observed') LIMIT 1`,
        )
        .get(batchId);
      if (incomplete) return false;
      const result = db
        .prepare('DELETE FROM chat_drafts WHERE id=? AND account_id=? AND revision=?')
        .run(batch.draft_id, batch.account_id, batch.draft_revision);
      return result.changes === 1;
    })
    .immediate();
}

/** A launch never consumes old authorizations; a claimed request is always uncertain after interruption. */
export function expireImessageLaunchAuthorizations(db: Db, highWater: number, now: number): number {
  return db
    .transaction(() => {
      const claimed = db
        .prepare(
          `SELECT a.part_id FROM imessage_send_authorizations a
      JOIN imessage_send_parts p ON p.id=a.part_id WHERE a.state='claimed' AND a.claimed_at<=? AND p.state='dispatching'
      ORDER BY a.claimed_at,a.id LIMIT 50`,
        )
        .all(highWater) as { part_id: string }[];
      for (const { part_id } of claimed)
        db.prepare(
          "UPDATE imessage_send_parts SET state='uncertain',error_code='interrupted',updated_at=? WHERE id=?",
        ).run(now, part_id);
      const expired = db
        .prepare(
          `SELECT id FROM imessage_send_authorizations WHERE state='prepared' AND created_at<=?
      ORDER BY created_at,id LIMIT ?`,
        )
        .all(highWater, Math.max(0, 50 - claimed.length)) as { id: string }[];
      for (const { id } of expired)
        db.prepare("UPDATE imessage_send_authorizations SET state='expired' WHERE id=?").run(id);
      for (const { part_id } of claimed)
        db.prepare("UPDATE imessage_send_authorizations SET state='settled' WHERE part_id=? AND state='claimed'").run(
          part_id,
        );
      return claimed.length + expired.length;
    })
    .immediate();
}

/** Stop an interrupted batch without granting its untouched siblings a later send. */
export function expireImessageBatchAuthorizations(db: Db, batchId: string, _now: number): void {
  db.prepare(
    `UPDATE imessage_send_authorizations SET state='expired'
    WHERE state='prepared' AND part_id IN
      (SELECT id FROM imessage_send_parts WHERE batch_id=?)`,
  ).run(batchId);
}
