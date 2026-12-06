import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
import type { WhatsappBatch } from '../../shared/web/whatsappSend';
import { getWhatsappBatch } from './whatsappSendReads';
import { validateWhatsappAcceptedOperation } from './whatsappSendExecution';

interface RetryInput {
  accountId: string;
  operationId: string;
  requestId: string;
  duplicateRiskApproved: boolean;
}

interface RemainingInput {
  accountId: string;
  batchId: string;
  operationId: string;
  requestId: string;
}

interface SourceRow {
  account_id: string;
  batch_id: string;
  state: string;
  part_json: string;
  kind: string;
  request_digest: string;
  snapshot_json: string;
  recipient_proofs_json: string;
  recipient_target_kind: string;
  draft_id: string;
  draft_revision: number;
  action: string;
  account_jid: string;
  account_generation: number;
  store_binding: string;
  target_jid: string | null;
}

function validRequestId(requestId: string): void {
  if (!requestId || requestId.length > 128) throw new Error('whatsapp-send-request-invalid');
}

function sourceRow(db: Db, accountId: string, operationId: string): SourceRow | undefined {
  return db
    .prepare(
      `SELECT b.account_id,o.batch_id,o.state,o.part_json,o.kind,o.request_digest,
      b.snapshot_json,b.recipient_proofs_json,b.recipient_target_kind,b.draft_id,b.draft_revision,b.action,
      b.account_jid,b.account_generation,b.store_binding,b.target_jid
    FROM whatsapp_send_operations o JOIN whatsapp_send_batches b ON b.id=o.batch_id
    WHERE o.id=? AND b.account_id=?`,
    )
    .get(operationId, accountId) as SourceRow | undefined;
}

/** A root slot is satisfied only by its own Sent outcome or its newest exact Sent successor. */
export function whatsappSlotSent(db: Db, rootOperationId: string): boolean {
  const original = db.prepare('SELECT state FROM whatsapp_send_operations WHERE id=?').get(rootOperationId) as
    { state: string } | undefined;
  if (original?.state === 'sent') return true;
  const newest = db
    .prepare(
      `SELECT o.state FROM whatsapp_send_successors s
    JOIN whatsapp_send_operations o ON o.id=s.successor_operation_id
    WHERE s.root_operation_id=? ORDER BY s.attempt_ordinal DESC LIMIT 1`,
    )
    .get(rootOperationId) as { state: string } | undefined;
  return newest?.state === 'sent';
}

export function whatsappPrecedingSlotsSent(db: Db, batchId: string, partIndex: number): boolean {
  const preceding = db
    .prepare(
      `SELECT id FROM whatsapp_send_operations
    WHERE batch_id=? AND part_index<? ORDER BY part_index`,
    )
    .all(batchId, partIndex) as { id: string }[];
  return preceding.every((row) => whatsappSlotSent(db, row.id));
}

export function retryWhatsappOperation(db: Db, input: RetryInput, now: number): WhatsappBatch {
  validRequestId(input.requestId);
  return db
    .transaction(() => {
      const source = sourceRow(db, input.accountId, input.operationId);
      if (!source) throw new Error('whatsapp-send-operation-missing');
      const parentLineage = db
        .prepare(
          `SELECT root_operation_id,attempt_ordinal,origin_draft_id,origin_draft_revision
      FROM whatsapp_send_successors WHERE successor_operation_id=? AND account_id=?`,
        )
        .get(input.operationId, input.accountId) as
        | {
            root_operation_id: string;
            attempt_ordinal: number;
            origin_draft_id: string;
            origin_draft_revision: number;
          }
        | undefined;
      const rootId = parentLineage?.root_operation_id ?? input.operationId;
      const prior = db
        .prepare(
          `SELECT successor_batch_id,duplicate_risk_approved FROM whatsapp_send_successors
      WHERE account_id=? AND root_operation_id=? AND request_id=?`,
        )
        .get(input.accountId, rootId, input.requestId) as
        | {
            successor_batch_id: string;
            duplicate_risk_approved: number;
          }
        | undefined;
      if (prior) {
        if (prior.duplicate_risk_approved !== Number(input.duplicateRiskApproved))
          throw new Error('whatsapp-send-request-identity-reused');
        return getWhatsappBatch(db, input.accountId, prior.successor_batch_id)!;
      }
      const latest = db
        .prepare(
          `SELECT successor_operation_id,attempt_ordinal
      FROM whatsapp_send_successors WHERE account_id=? AND root_operation_id=?
      ORDER BY attempt_ordinal DESC LIMIT 1`,
        )
        .get(input.accountId, rootId) as
        | {
            successor_operation_id: string;
            attempt_ordinal: number;
          }
        | undefined;
      if ((latest?.successor_operation_id ?? rootId) !== input.operationId)
        throw new Error('whatsapp-send-stale-successor');
      if (source.state === 'sent') throw new Error('whatsapp-send-retry-sent');
      if (source.state === 'uncertain' && !input.duplicateRiskApproved)
        throw new Error('whatsapp-send-duplicate-risk-required');
      if (source.state !== 'uncertain' && source.state !== 'failed-before-dispatch')
        throw new Error('whatsapp-send-retry-unavailable');
      validateWhatsappAcceptedOperation(db, input.accountId, input.operationId);
      const batchId = randomUUID();
      const operationId = randomUUID();
      const originDraftId = parentLineage?.origin_draft_id ?? source.draft_id;
      const originRevision = parentLineage?.origin_draft_revision ?? source.draft_revision;
      db.prepare(
        `INSERT INTO whatsapp_send_batches
      (id,account_id,draft_id,draft_revision,action,account_jid,account_generation,store_binding,
       target_jid,snapshot_json,recipient_proofs_json,recipient_target_kind,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        batchId,
        input.accountId,
        `whatsapp-successor:${batchId}`,
        originRevision,
        source.action,
        source.account_jid,
        source.account_generation,
        source.store_binding,
        source.target_jid,
        source.snapshot_json,
        source.recipient_proofs_json,
        source.recipient_target_kind,
        now,
      );
      db.prepare(
        `INSERT INTO whatsapp_send_operations
      (id,batch_id,part_index,kind,request_digest,part_json,state,created_at,updated_at)
      VALUES(?, ?, 0, ?, ?, ?, 'prepared', ?, ?)`,
      ).run(operationId, batchId, source.kind, source.request_digest, source.part_json, now, now);
      db.prepare(
        `INSERT INTO whatsapp_send_authorizations(id,operation_id,ordinal,state,created_at)
      VALUES(?,?,1,'prepared',?)`,
      ).run(randomUUID(), operationId, now);
      db.prepare(
        `INSERT INTO whatsapp_send_file_leases
      (operation_id,file_id,account_id,relative_path,filename,bytes,digest,expected_device,expected_inode)
      SELECT ?,file_id,account_id,relative_path,filename,bytes,digest,expected_device,expected_inode
      FROM whatsapp_send_file_leases WHERE operation_id=?`,
      ).run(operationId, input.operationId);
      db.prepare(
        `INSERT INTO whatsapp_send_successors
      (successor_operation_id,successor_batch_id,account_id,root_operation_id,parent_operation_id,
       request_id,attempt_ordinal,origin_draft_id,origin_draft_revision,duplicate_risk_approved,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        operationId,
        batchId,
        input.accountId,
        rootId,
        input.operationId,
        input.requestId,
        (latest?.attempt_ordinal ?? 0) + 1,
        originDraftId,
        originRevision,
        Number(input.duplicateRiskApproved),
        now,
      );
      return getWhatsappBatch(db, input.accountId, batchId)!;
    })
    .immediate();
}

export function authorizeWhatsappRemaining(
  db: Db,
  input: RemainingInput,
  now: number,
): { operationId: string; authorizationId: string } {
  validRequestId(input.requestId);
  return db
    .transaction(() => {
      const source = sourceRow(db, input.accountId, input.operationId);
      if (!source || source.batch_id !== input.batchId) throw new Error('whatsapp-send-operation-missing');
      const prior = db
        .prepare(
          `SELECT authorization_id FROM whatsapp_send_resumptions
      WHERE operation_id=? AND request_id=?`,
        )
        .get(input.operationId, input.requestId) as { authorization_id: string } | undefined;
      if (prior) return { operationId: input.operationId, authorizationId: prior.authorization_id };
      if (source.state !== 'prepared') throw new Error('whatsapp-send-remaining-unavailable');
      validateWhatsappAcceptedOperation(db, input.accountId, input.operationId);
      const position = db
        .prepare('SELECT part_index FROM whatsapp_send_operations WHERE id=?')
        .get(input.operationId) as { part_index: number };
      if (!whatsappPrecedingSlotsSent(db, input.batchId, position.part_index))
        throw new Error('whatsapp-send-preceding-unresolved');
      db.prepare(
        `UPDATE whatsapp_send_authorizations
      SET state='settled',outcome_json='{"state":"superseded"}'
      WHERE operation_id=? AND state='prepared'`,
      ).run(input.operationId);
      const ordinal = (
        db
          .prepare(
            `SELECT COALESCE(MAX(ordinal),0)+1 AS next
      FROM whatsapp_send_authorizations WHERE operation_id=?`,
          )
          .get(input.operationId) as { next: number }
      ).next;
      const authorizationId = randomUUID();
      db.prepare(
        `INSERT INTO whatsapp_send_authorizations(id,operation_id,ordinal,state,created_at)
      VALUES(?,?,?,'prepared',?)`,
      ).run(authorizationId, input.operationId, ordinal, now);
      db.prepare(
        `INSERT INTO whatsapp_send_resumptions(operation_id,request_id,authorization_id,created_at)
      VALUES(?,?,?,?)`,
      ).run(input.operationId, input.requestId, authorizationId, now);
      return { operationId: input.operationId, authorizationId };
    })
    .immediate();
}

export function cancelWhatsappRemaining(
  db: Db,
  input: { accountId: string; batchId: string; requestId: string },
  now: number,
): WhatsappBatch {
  validRequestId(input.requestId);
  return db
    .transaction(() => {
      const batch = getWhatsappBatch(db, input.accountId, input.batchId);
      if (!batch) throw new Error('whatsapp-send-batch-missing');
      const prior = db
        .prepare(
          `SELECT 1 FROM whatsapp_send_cancellations
      WHERE batch_id=? AND request_id=? AND account_id=?`,
        )
        .get(input.batchId, input.requestId, input.accountId);
      if (prior) return batch;
      const prepared = batch.operations.filter((op) => op.state === 'prepared');
      for (const operation of prepared) {
        db.prepare(
          `UPDATE whatsapp_send_operations SET state='cancelled',updated_at=?
        WHERE id=? AND state='prepared'`,
        ).run(now, operation.id);
        db.prepare(
          `UPDATE whatsapp_send_authorizations SET state='settled',
        outcome_json='{"state":"cancelled"}' WHERE operation_id=? AND state='prepared'`,
        ).run(operation.id);
        db.prepare('DELETE FROM whatsapp_send_file_leases WHERE operation_id=?').run(operation.id);
      }
      db.prepare(
        `INSERT INTO whatsapp_send_cancellations(batch_id,request_id,account_id,created_at)
      VALUES(?,?,?,?)`,
      ).run(input.batchId, input.requestId, input.accountId, now);
      return getWhatsappBatch(db, input.accountId, input.batchId)!;
    })
    .immediate();
}

/** Records a user's selected group; it is never treated as helper success evidence. */
export function resolveWhatsappGroupUncertainty(
  db: Db,
  input: { accountId: string; operationId: string; selectedGroupJid: string; requestId: string },
  now: number,
): { operationId: string; selectedGroupJid: string } {
  validRequestId(input.requestId);
  return db
    .transaction(() => {
      const source = sourceRow(db, input.accountId, input.operationId);
      if (
        !source ||
        source.kind !== 'create-group' ||
        source.state !== 'uncertain' ||
        !input.selectedGroupJid.endsWith('@g.us')
      )
        throw new Error('whatsapp-send-group-resolution-invalid');
      const selected = db
        .prepare(
          `SELECT 1 FROM whatsapp_chats
      WHERE account_id=? AND chat_jid=? AND kind='group'`,
        )
        .get(input.accountId, input.selectedGroupJid);
      if (!selected) throw new Error('whatsapp-send-group-selection-missing');
      const prior = db
        .prepare(
          `SELECT request_id,selected_group_jid FROM whatsapp_send_group_resolutions
      WHERE operation_id=? AND account_id=?`,
        )
        .get(input.operationId, input.accountId) as { request_id: string; selected_group_jid: string } | undefined;
      if (prior) {
        if (prior.request_id !== input.requestId || prior.selected_group_jid !== input.selectedGroupJid)
          throw new Error('whatsapp-send-group-resolution-already-recorded');
        return { operationId: input.operationId, selectedGroupJid: prior.selected_group_jid };
      }
      db.prepare(
        `INSERT INTO whatsapp_send_group_resolutions
      (operation_id,account_id,request_id,selected_group_jid,created_at) VALUES(?,?,?,?,?)`,
      ).run(input.operationId, input.accountId, input.requestId, input.selectedGroupJid, now);
      return { operationId: input.operationId, selectedGroupJid: input.selectedGroupJid };
    })
    .immediate();
}
