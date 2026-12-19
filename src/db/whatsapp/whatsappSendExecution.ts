import type { Db } from '../index';
import type {
  WhatsappCreateGroupSnapshot,
  WhatsappOperation,
  WhatsappOperationState,
  WhatsappRecipientProof,
  WhatsappSendSnapshot,
} from '../../shared/web/whatsappSend';
import type { WhatsappSerializedPart } from '../../shared/web/whatsappCompose';

/**
 * The operation states after which Brief never dispatches the operation again: WhatsApp took it (`sent`), or it ended
 * before any dispatch. A retry or a repeat makes a successor operation (`whatsapp_send_successors`), which replaces its
 * parent. Recovery (`listWhatsappRecoveryOperationIds`) works on `uploading`, `sending` and `uncertain`; `prepared` and
 * `waiting` still wait for their dispatch. The live profile step of the personal test profiles reads this set.
 */
export const WHATSAPP_OPERATION_FINAL_STATES: readonly WhatsappOperationState[] = [
  'sent',
  'failed-before-dispatch',
  'cancelled',
];
import { getWhatsappOperation } from './whatsappSendReads';
import { validateWhatsappAcceptedBinding } from './whatsappSendAttempts';
import { validateWhatsappQuote } from './whatsappReplyTarget';
import { findVerifiedWhatsappDirect } from './whatsappDirectAliases';
import { validateChatDraftRecipientProof } from '../chat/chatRecipients';
type WhatsappWireRequest = {
  operationId: string;
  authorizationId: string;
  accountJid: string;
  storeBinding: string;
  kind: 'text' | 'file' | 'create-group';
  requestDigest?: string;
};

export type WhatsappAcceptedPart =
  WhatsappSerializedPart | { kind: 'create-group'; index: number; name: string; members: string[] };

export interface WhatsappOperationExecution {
  operation: WhatsappOperation;
  accountId: string;
  accountJid: string;
  accountGeneration: number;
  storeBinding: string;
  targetJid: string | null;
  snapshot: WhatsappSendSnapshot | WhatsappCreateGroupSnapshot;
  part: WhatsappAcceptedPart;
  recipientProofs: WhatsappRecipientProof[];
  recipientTargetKind: 'legacy' | 'existing-conversation' | 'new-recipient' | 'group';
  authorization: { id: string; state: 'prepared' | 'claimed' | 'settled' } | null;
  wireRequest: { request: WhatsappWireRequest; digest: string } | null;
}

/** Private worker read, account-filtered in SQL. Never expose accepted payloads to display lanes. */
export function getWhatsappOperationExecution(
  db: Db,
  accountId: string,
  operationId: string,
): WhatsappOperationExecution | null {
  const row = db
    .prepare(
      `SELECT b.account_id,b.account_jid,b.account_generation,b.store_binding,b.target_jid,
      b.snapshot_json,b.recipient_proofs_json,b.recipient_target_kind,o.part_json
    FROM whatsapp_send_operations o JOIN whatsapp_send_batches b ON b.id=o.batch_id
    WHERE b.account_id=? AND o.id=?`,
    )
    .get(accountId, operationId) as
    | {
        account_id: string;
        account_jid: string;
        account_generation: number;
        store_binding: string;
        target_jid: string | null;
        snapshot_json: string;
        recipient_proofs_json: string;
        recipient_target_kind: WhatsappOperationExecution['recipientTargetKind'];
        part_json: string;
      }
    | undefined;
  if (!row) return null;
  const operation = getWhatsappOperation(db, accountId, operationId);
  if (!operation) return null;
  const auth = db
    .prepare(
      `SELECT id,state FROM whatsapp_send_authorizations
    WHERE operation_id=? ORDER BY ordinal DESC LIMIT 1`,
    )
    .get(operationId) as { id: string; state: 'prepared' | 'claimed' | 'settled' } | undefined;
  const wire = db
    .prepare(
      `SELECT request_digest,request_json FROM whatsapp_send_wire_requests
    WHERE operation_id=?`,
    )
    .get(operationId) as { request_digest: string; request_json: string } | undefined;
  return {
    operation,
    accountId: row.account_id,
    accountJid: row.account_jid,
    accountGeneration: row.account_generation,
    storeBinding: row.store_binding,
    targetJid: row.target_jid,
    snapshot: JSON.parse(row.snapshot_json) as WhatsappSendSnapshot | WhatsappCreateGroupSnapshot,
    part: JSON.parse(row.part_json) as WhatsappAcceptedPart,
    recipientProofs: JSON.parse(row.recipient_proofs_json) as WhatsappRecipientProof[],
    recipientTargetKind: row.recipient_target_kind,
    authorization: auth ?? null,
    wireRequest: wire
      ? { request: JSON.parse(wire.request_json) as WhatsappWireRequest, digest: wire.request_digest }
      : null,
  };
}

/** Recheck the immutable accepted work without consulting its mutable origin draft. */
export function validateWhatsappAcceptedOperation(
  db: Db,
  accountId: string,
  operationId: string,
): WhatsappOperationExecution {
  const execution = getWhatsappOperationExecution(db, accountId, operationId);
  if (!execution) throw new Error('whatsapp-send-operation-missing');
  const { snapshot, part, recipientProofs, recipientTargetKind } = execution;
  validateWhatsappAcceptedBinding(db, snapshot);
  if (
    snapshot.accountId !== accountId ||
    snapshot.accountJid !== execution.accountJid ||
    snapshot.accountGeneration !== execution.accountGeneration ||
    snapshot.storeBinding !== execution.storeBinding
  )
    throw new Error('whatsapp-send-accepted-binding-changed');
  const group = 'kind' in snapshot;
  const selected = group ? snapshot.members : [snapshot.targetJid];
  if (
    (group &&
      (part.kind !== 'create-group' ||
        execution.targetJid !== null ||
        part.name !== snapshot.name ||
        JSON.stringify(part.members) !== JSON.stringify(snapshot.members))) ||
    (!group && (part.kind === 'create-group' || execution.targetJid !== snapshot.targetJid))
  )
    throw new Error('whatsapp-send-accepted-target-changed');
  if (
    !Array.isArray(recipientProofs) ||
    (group &&
      (recipientTargetKind !== 'group' ||
        recipientProofs.length !== selected.length ||
        new Set(recipientProofs.map((proof) => proof.verifiedJid)).size !== selected.length)) ||
    (!group &&
      (('existing-conversation' !== recipientTargetKind && 'new-recipient' !== recipientTargetKind) ||
        (recipientTargetKind === 'new-recipient' && recipientProofs.length !== 1) ||
        (recipientTargetKind === 'existing-conversation' && recipientProofs.length > 1)))
  )
    throw new Error('whatsapp-send-accepted-proof-missing');
  for (const proof of recipientProofs) {
    if (
      !selected.includes(proof.verifiedJid) ||
      proof.accountId !== accountId ||
      proof.accountGeneration !== execution.accountGeneration ||
      proof.storeBinding !== execution.storeBinding ||
      proof.draftRevision !== snapshot.revision
    )
      throw new Error('whatsapp-send-accepted-proof-changed');
    if (proof.proofKind === 'new-number') {
      const collision = findVerifiedWhatsappDirect(db, accountId, proof);
      if (collision && collision !== proof.verifiedJid) throw new Error('whatsapp-send-recipient-conflict');
    } else {
      if (
        proof.localRecipient.source !== 'whatsapp' ||
        proof.localRecipient.accountId !== accountId ||
        proof.localRecipient.nativeId !== proof.selectedIdentity ||
        proof.selectedIdentity !== proof.verifiedJid
      )
        throw new Error('whatsapp-send-accepted-proof-changed');
      validateChatDraftRecipientProof(
        db,
        {
          recipient: proof.localRecipient,
          witness: proof.localWitness,
        },
        proof.localRecipient,
      );
    }
  }
  if (!group && snapshot.quote) validateWhatsappQuote(db, snapshot.quote, accountId, snapshot.targetJid);
  return execution;
}

/** The exact helper bytes are frozen before the claim or any provider command. */
export function recordWhatsappWireRequest(
  db: Db,
  accountId: string,
  operationId: string,
  authorizationId: string,
  request: WhatsappWireRequest,
  digest: string,
  now: number,
): void {
  db.transaction(() => {
    const execution = getWhatsappOperationExecution(db, accountId, operationId);
    if (!execution || execution.authorization?.id !== authorizationId || execution.authorization.state !== 'prepared')
      throw new Error('whatsapp-send-not-authorized');
    if (
      request.operationId !== operationId ||
      request.authorizationId !== authorizationId ||
      request.accountJid !== execution.accountJid ||
      request.storeBinding !== execution.storeBinding ||
      request.kind !== execution.operation.kind ||
      request.requestDigest !== digest
    )
      throw new Error('whatsapp-send-wire-mismatch');
    const prior = execution.wireRequest;
    if (prior) {
      if (prior.digest !== digest || JSON.stringify(prior.request) !== JSON.stringify(request))
        throw new Error('whatsapp-send-wire-changed');
      return;
    }
    db.prepare(
      `INSERT INTO whatsapp_send_wire_requests
      (operation_id,authorization_id,request_digest,request_json,recorded_at) VALUES(?,?,?,?,?)`,
    ).run(operationId, authorizationId, digest, JSON.stringify(request), now);
  }).immediate();
}

export interface WhatsappHelperObservation {
  operationId: string;
  state: 'acknowledged' | 'uncertain' | 'uploading' | 'failed-before-dispatch';
  requestDigest: string;
  nativeId?: string | undefined;
  envelope?: unknown;
  reason?: string | undefined;
}

/** Save helper evidence before state settlement or source publication. This does not invent Sent. */
export function recordWhatsappHelperObservation(
  db: Db,
  accountId: string,
  operationId: string,
  outcome: WhatsappHelperObservation,
  now: number,
): void {
  db.transaction(() => {
    const execution = getWhatsappOperationExecution(db, accountId, operationId);
    if (
      !execution?.wireRequest ||
      !execution.authorization ||
      !['claimed', 'settled'].includes(execution.authorization.state) ||
      outcome.operationId !== operationId ||
      outcome.requestDigest !== execution.wireRequest.digest
    )
      throw new Error('whatsapp-send-helper-observation-mismatch');
    if (outcome.state === 'acknowledged') {
      if (!outcome.nativeId || outcome.envelope === undefined)
        throw new Error('whatsapp-send-helper-receipt-incomplete');
      const prior = db
        .prepare('SELECT receipt_json,native_envelope_json FROM whatsapp_send_receipts WHERE operation_id=?')
        .get(operationId) as { receipt_json: string; native_envelope_json: string | null } | undefined;
      const receipt = JSON.stringify({ operationId, requestDigest: outcome.requestDigest, nativeId: outcome.nativeId });
      const envelope = JSON.stringify(outcome.envelope);
      if (prior) {
        if (prior.receipt_json !== receipt || prior.native_envelope_json !== envelope)
          throw new Error('whatsapp-send-helper-receipt-changed');
      } else {
        db.prepare(
          `INSERT INTO whatsapp_send_receipts(operation_id,receipt_json,native_envelope_json,received_at)
          VALUES(?,?,?,?)`,
        ).run(operationId, receipt, envelope, now);
      }
    }
    if (outcome.state === 'uploading') {
      db.prepare(
        `INSERT OR IGNORE INTO whatsapp_send_upload_facts(operation_id,fact_id,fact_json)
        VALUES(?,?,?)`,
      ).run(operationId, outcome.requestDigest, JSON.stringify(outcome));
    }
  }).immediate();
}

/** Bounded private recovery scan; no display reader or mutable draft join. */
export function listWhatsappRecoveryOperationIds(db: Db, accountId: string, limit = 50): string[] {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new Error('whatsapp-send-recovery-limit');
  return (
    db
      .prepare(
        `SELECT o.id FROM whatsapp_send_operations o
    JOIN whatsapp_send_batches b ON b.id=o.batch_id
    WHERE b.account_id=? AND (o.state IN ('sending','uploading','uncertain') OR
      (o.state='sent' AND o.synchronization_pending=1))
    ORDER BY o.updated_at ASC,o.id ASC LIMIT ?`,
      )
      .all(accountId, limit) as Array<{ id: string }>
  ).map((row) => row.id);
}

export interface WhatsappRecoveryCursor {
  id: string;
  createdAt: number;
}

/** A rowid ceiling excludes operations accepted after the launch snapshot, even within the same millisecond. */
export function whatsappRecoveryHighWater(db: Db, accountId: string): number {
  const row = db
    .prepare(
      `SELECT COALESCE(MAX(o.rowid),0) value FROM whatsapp_send_operations o
    JOIN whatsapp_send_batches b ON b.id=o.batch_id WHERE b.account_id=?`,
    )
    .get(accountId) as { value: number };
  return row.value;
}

/** Stable keyset pages keep moving when an unresolved operation remains unchanged or another one settles. */
export function listWhatsappRecoveryPage(
  db: Db,
  accountId: string,
  input: { cutoff: number; highWater: number; limit: number; after?: WhatsappRecoveryCursor },
): WhatsappRecoveryCursor[] {
  const { cutoff, highWater, limit, after } = input;
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 50 ||
    !Number.isSafeInteger(cutoff) ||
    !Number.isSafeInteger(highWater) ||
    highWater < 0
  )
    throw new Error('whatsapp-send-recovery-limit');
  return db
    .prepare(
      `SELECT o.id,o.created_at createdAt FROM whatsapp_send_operations o
    JOIN whatsapp_send_batches b ON b.id=o.batch_id
    WHERE b.account_id=? AND o.rowid<=? AND o.created_at<=?
      AND (o.state IN ('sending','uploading','uncertain') OR
        (o.state='sent' AND o.synchronization_pending=1))
      AND (? IS NULL OR o.created_at>? OR (o.created_at=? AND o.id>?))
    ORDER BY o.created_at ASC,o.id ASC LIMIT ?`,
    )
    .all(
      accountId,
      highWater,
      cutoff,
      after?.id ?? null,
      after?.createdAt ?? -1,
      after?.createdAt ?? -1,
      after?.id ?? '',
      limit,
    ) as WhatsappRecoveryCursor[];
}

/** Private, exact native envelope; never served through reader DTOs. */
export function whatsappNativeSendEnvelope(db: Db, accountId: string, operationId: string): unknown | null {
  const execution = getWhatsappOperationExecution(db, accountId, operationId);
  if (!execution || execution.operation.state !== 'sent' || !execution.authorization || !execution.wireRequest)
    return null;
  const row = db
    .prepare(`SELECT native_envelope_json FROM whatsapp_send_receipts WHERE operation_id=?`)
    .get(operationId) as { native_envelope_json: string | null } | undefined;
  return row?.native_envelope_json ? (JSON.parse(row.native_envelope_json) as unknown) : null;
}

/** Account-owned chat facts for an acknowledged envelope's ordinary source mapping. */
export function whatsappSendPublicationChat(
  db: Db,
  accountId: string,
  chatJid: string,
): { name: string | null; members: string[] } {
  const chat = db
    .prepare(`SELECT name FROM whatsapp_chats WHERE account_id=? AND chat_jid=?`)
    .get(accountId, chatJid) as { name: string | null } | undefined;
  const members = db
    .prepare(
      `SELECT jid FROM whatsapp_chat_members
    WHERE account_id=? AND chat_jid=? ORDER BY ordinal`,
    )
    .all(accountId, chatJid) as Array<{ jid: string }>;
  return { name: chat?.name ?? null, members: members.map((member) => member.jid) };
}

/** Clear the private synchronization marker only after source publication succeeds. */
export function markWhatsappSendSynchronized(
  db: Db,
  accountId: string,
  operationId: string,
  generation: number,
  storeBinding: string,
  now: number,
): void {
  db.transaction(() => {
    const execution = getWhatsappOperationExecution(db, accountId, operationId);
    if (
      !execution ||
      execution.accountGeneration !== generation ||
      execution.storeBinding !== storeBinding ||
      execution.operation.state !== 'sent'
    )
      throw new Error('whatsapp-send-publication-fenced');
    validateWhatsappAcceptedBinding(db, execution.snapshot);
    const updated = db
      .prepare(
        `UPDATE whatsapp_send_operations
      SET synchronization_pending=0,updated_at=? WHERE id=? AND state='sent'`,
      )
      .run(now, operationId);
    if (updated.changes !== 1) throw new Error('whatsapp-send-publication-fenced');
  }).immediate();
}
