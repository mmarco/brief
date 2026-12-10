/** Durable, private WhatsApp send/create journal. No helper or provider calls live here. */
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Db } from '../index';
import { chatDraftRow } from '../chat/chatDrafts';
import { requireChatAccount } from '../chat/chatLocalState';
import { getSourceConnection } from '../source/sourceAccounts';
import { whatsappStoreFor } from './whatsappAccounts';
import { getWhatsappPreparation, validateWhatsappPreparationTarget } from './whatsappSendPreparationStore';
import { acquireWhatsappFileLeases } from './whatsappSendFiles';
import { getWhatsappBatch, getWhatsappOperation } from './whatsappSendReads';
import { canonicalWhatsappPartBytes, serializeWhatsappDraft } from '../../shared/web/whatsappCompose';
import {
  validateWhatsappCreateGroupSnapshot,
  type WhatsappAuthorizedOperation,
  type WhatsappBatch,
  type WhatsappCreateGroupSnapshot,
  type WhatsappGroupCreationResult,
  type WhatsappOperation,
  type WhatsappOperationOutcome,
  type WhatsappSendSnapshot,
} from '../../shared/web/whatsappSend';

type Snapshot = WhatsappSendSnapshot | WhatsappCreateGroupSnapshot;
interface BatchRow {
  id: string;
  snapshot_json: string;
}
interface ClaimRow {
  id: string;
  batch_id: string;
  kind: WhatsappOperation['kind'];
  request_digest: string;
  state: WhatsappOperation['state'];
  account_id: string;
  account_generation: number;
  store_binding: string;
  snapshot_json: string;
  part_json: string;
  part_index: number;
}
const digest = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');
const isGroup = (snapshot: Snapshot): snapshot is WhatsappCreateGroupSnapshot => 'kind' in snapshot;
/** Root slot `p` has neither its own Sent outcome nor a Sent newest successor. */
const SLOT_NOT_SENT = `p.state<>'sent'
  AND NOT EXISTS (
    SELECT 1 FROM whatsapp_send_successors s
    JOIN whatsapp_send_operations child ON child.id=s.successor_operation_id
    WHERE s.root_operation_id=p.id AND child.state='sent'
      AND s.attempt_ordinal=(SELECT MAX(head.attempt_ordinal)
        FROM whatsapp_send_successors head WHERE head.root_operation_id=p.id)
  )`;

/**
 * Inside the Sent settlement: when every slot of the send this operation belongs to is Sent, delete the draft revision
 * that send froze. A newer saved revision, a group creation and an incomplete send keep the draft. Publication is not
 * awaited. A replay finds no matching draft row and changes nothing.
 */
function completeWhatsappDraftIfSent(db: Db, operationId: string): boolean {
  const origin = db
    .prepare(
      `SELECT b.id,b.account_id,b.draft_id,b.draft_revision,b.action FROM whatsapp_send_batches b
      WHERE b.id=COALESCE(
        (SELECT root.batch_id FROM whatsapp_send_successors s
          JOIN whatsapp_send_operations root ON root.id=s.root_operation_id WHERE s.successor_operation_id=?),
        (SELECT o.batch_id FROM whatsapp_send_operations o WHERE o.id=?))`,
    )
    .get(operationId, operationId) as
    { id: string; account_id: string; draft_id: string; draft_revision: number; action: string } | undefined;
  if (!origin || origin.action !== 'send') return false;
  if (
    db
      .prepare(`SELECT 1 FROM whatsapp_send_operations p WHERE p.batch_id=? AND ${SLOT_NOT_SENT} LIMIT 1`)
      .get(origin.id)
  )
    return false;
  return (
    db
      .prepare("DELETE FROM chat_drafts WHERE id=? AND account_id=? AND source='whatsapp' AND revision=?")
      .run(origin.draft_id, origin.account_id, origin.draft_revision).changes === 1
  );
}

export function validateWhatsappAcceptedBinding(db: Db, snapshot: Snapshot): void {
  requireChatAccount(db, 'whatsapp', snapshot.accountId);
  const connection = getSourceConnection(db, snapshot.accountId);
  const store = whatsappStoreFor(db, snapshot.accountId);
  if (
    !connection.enabled ||
    connection.generation !== snapshot.accountGeneration ||
    !store ||
    store.link_state !== 'linked' ||
    store.own_jid !== snapshot.accountJid ||
    store.epoch !== snapshot.storeBinding
  )
    throw new Error('whatsapp-send-account-changed');
}
function validatePrepared(db: Db, snapshot: Snapshot): void {
  const draft = chatDraftRow(db, snapshot.draftId);
  if (
    !draft ||
    draft.source !== 'whatsapp' ||
    draft.account_id !== snapshot.accountId ||
    draft.revision !== snapshot.revision
  )
    throw new Error('whatsapp-send-draft-changed');
  const prep = getWhatsappPreparation(db, snapshot.draftId, snapshot.revision);
  if (!prep) throw new Error('whatsapp-send-unprepared');
  validateWhatsappPreparationTarget(prep, draft.conversation_id, snapshot.accountId, snapshot.revision);
  if (isGroup(snapshot)) {
    validateWhatsappCreateGroupSnapshot(snapshot);
    if (
      draft.conversation_id !== null ||
      !prep.group ||
      prep.conversationJid !== null ||
      prep.group.name !== snapshot.name ||
      !isDeepStrictEqual(prep.group.members, snapshot.members) ||
      snapshot.members.some(
        (member) =>
          !prep.recipientProofs.some(
            (proof) =>
              proof.verifiedJid === member &&
              proof.accountId === snapshot.accountId &&
              proof.accountGeneration === snapshot.accountGeneration &&
              proof.storeBinding === snapshot.storeBinding &&
              proof.draftRevision === snapshot.revision,
          ),
      )
    )
      throw new Error('whatsapp-send-group-changed');
    return;
  }
  if (
    draft.body !== snapshot.text ||
    !snapshot.targetJid ||
    (draft.conversation_id !== null && snapshot.targetJid !== draft.conversation_id) ||
    (prep.conversationJid !== null && prep.conversationJid !== snapshot.targetJid) ||
    !isDeepStrictEqual(prep.quote, snapshot.quote) ||
    !isDeepStrictEqual(prep.mentions, snapshot.mentions) ||
    !(
      (draft.conversation_id !== null && prep.conversationJid === snapshot.targetJid) ||
      (draft.conversation_id === null &&
        prep.recipientProofs.some(
          (proof) =>
            proof.verifiedJid === snapshot.targetJid &&
            proof.accountId === snapshot.accountId &&
            proof.accountGeneration === snapshot.accountGeneration &&
            proof.storeBinding === snapshot.storeBinding &&
            proof.draftRevision === snapshot.revision,
        ))
    )
  )
    throw new Error('whatsapp-send-target-changed');
  serializeWhatsappDraft(snapshot);
}

export function acceptWhatsappSend(db: Db, snapshot: Snapshot, now: number): WhatsappBatch {
  return db
    .transaction(() => {
      const action = isGroup(snapshot) ? 'create-group' : 'send';
      const prior = db
        .prepare(
          'SELECT id,snapshot_json FROM whatsapp_send_batches WHERE draft_id=? AND draft_revision=? AND action=?',
        )
        .get(snapshot.draftId, snapshot.revision, action) as BatchRow | undefined;
      if (prior) {
        if (!isDeepStrictEqual(JSON.parse(prior.snapshot_json), snapshot))
          throw new Error('whatsapp-send-identity-reused');
        return getWhatsappBatch(db, snapshot.accountId, prior.id)!;
      }
      validateWhatsappAcceptedBinding(db, snapshot);
      validatePrepared(db, snapshot);
      const preparation = getWhatsappPreparation(db, snapshot.draftId, snapshot.revision)!;
      const draft = chatDraftRow(db, snapshot.draftId)!;
      const recipientTargetKind = isGroup(snapshot)
        ? 'group'
        : draft.conversation_id === null
          ? 'new-recipient'
          : 'existing-conversation';
      const selected = isGroup(snapshot) ? snapshot.members : [snapshot.targetJid];
      const recipientProofs = selected.flatMap((jid) => {
        const proof = preparation.recipientProofs.find((candidate) => candidate.verifiedJid === jid);
        return proof ? [proof] : [];
      });
      if (isGroup(snapshot) && recipientProofs.length !== selected.length)
        throw new Error('whatsapp-send-group-changed');
      const parts = isGroup(snapshot)
        ? [{ kind: 'create-group' as const, index: 0, name: snapshot.name, members: snapshot.members }]
        : serializeWhatsappDraft(snapshot);
      if (!parts.length) throw new Error('whatsapp-send-empty');
      const batchId = randomUUID();
      db.prepare(
        `INSERT INTO whatsapp_send_batches
      (id,account_id,draft_id,draft_revision,action,account_jid,account_generation,store_binding,target_jid,snapshot_json,recipient_proofs_json,recipient_target_kind,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        batchId,
        snapshot.accountId,
        snapshot.draftId,
        snapshot.revision,
        action,
        snapshot.accountJid,
        snapshot.accountGeneration,
        snapshot.storeBinding,
        isGroup(snapshot) ? null : snapshot.targetJid,
        JSON.stringify(snapshot),
        JSON.stringify(recipientProofs),
        recipientTargetKind,
        now,
      );
      for (const part of parts) {
        const operationId = randomUUID();
        const bytes =
          part.kind === 'create-group'
            ? JSON.stringify({ name: part.name, members: part.members })
            : canonicalWhatsappPartBytes(part);
        db.prepare(
          `INSERT INTO whatsapp_send_operations
        (id,batch_id,part_index,kind,request_digest,part_json,state,created_at,updated_at)
        VALUES(?,?,?,?,?,?,'prepared',?,?)`,
        ).run(operationId, batchId, part.index, part.kind, digest(bytes), JSON.stringify(part), now, now);
        db.prepare(
          `INSERT INTO whatsapp_send_authorizations(id,operation_id,ordinal,state,created_at)
        VALUES(?,?,1,'prepared',?)`,
        ).run(randomUUID(), operationId, now);
        if (part.kind === 'file') acquireWhatsappFileLeases(db, operationId, [part.file.id]);
      }
      return getWhatsappBatch(db, snapshot.accountId, batchId)!;
    })
    .immediate();
}

export function claimWhatsappOperation(
  db: Db,
  operationId: string,
  authorizationId: string,
  now: number,
): WhatsappAuthorizedOperation {
  return db
    .transaction(() => {
      const row = db
        .prepare(
          `SELECT o.id,o.batch_id,o.part_index,o.kind,o.request_digest,o.state,o.part_json,
      b.account_id,b.account_generation,b.store_binding,b.snapshot_json FROM whatsapp_send_operations o
      JOIN whatsapp_send_batches b ON b.id=o.batch_id WHERE o.id=?`,
        )
        .get(operationId) as ClaimRow | undefined;
      const auth = db
        .prepare('SELECT state FROM whatsapp_send_authorizations WHERE id=? AND operation_id=?')
        .get(authorizationId, operationId) as { state: string } | undefined;
      if (!row || !auth || auth.state !== 'prepared' || row.state !== 'prepared')
        throw new Error('whatsapp-send-already-claimed');
      if (
        db
          .prepare(
            `SELECT 1 FROM whatsapp_send_operations p
            WHERE p.batch_id=? AND p.part_index<? AND ${SLOT_NOT_SENT} LIMIT 1`,
          )
          .get(row.batch_id, row.part_index)
      )
        throw new Error('whatsapp-send-preceding-unresolved');
      validateWhatsappAcceptedBinding(db, JSON.parse(row.snapshot_json) as Snapshot);
      const part = JSON.parse(row.part_json) as {
        kind: string;
        canonicalContent?: string;
        name?: string;
        members?: string[];
      };
      const content =
        part.kind === 'create-group'
          ? JSON.stringify({ name: part.name, members: part.members })
          : part.canonicalContent;
      if (!content || digest(content) !== row.request_digest) throw new Error('whatsapp-send-payload-changed');
      // Claims consume an existing reviewed authority; they never insert one.
      db.prepare("UPDATE whatsapp_send_authorizations SET state='claimed',claimed_at=? WHERE id=?").run(
        now,
        authorizationId,
      );
      db.prepare("UPDATE whatsapp_send_operations SET state='sending',updated_at=? WHERE id=?").run(now, operationId);
      return {
        operationId,
        authorizationId,
        requestDigest: row.request_digest,
        accountId: row.account_id,
        accountGeneration: row.account_generation,
        storeBinding: row.store_binding,
        kind: row.kind,
      };
    })
    .immediate();
}

/**
 * A part whose work stopped before its claim, because the account's page could not be used (a lost session that no
 * check recorded yet, add-browser-session-sources task 17.7). Only a claim lets the worker dispatch, so nothing was
 * sent: the part fails before dispatch with `code`, its prepared authority is settled, and Retry makes a successor.
 * Null when the part is no longer prepared with this authority: then another run owns it.
 */
export function failUnclaimedWhatsappOperation(
  db: Db,
  operationId: string,
  authorizationId: string,
  code: string,
  now: number,
): WhatsappOperation | null {
  if (!code || code.length > 128) throw new Error('whatsapp-send-outcome-invalid');
  return db
    .transaction(() => {
      const row = db
        .prepare(
          `SELECT o.state,b.account_id FROM whatsapp_send_operations o
          JOIN whatsapp_send_batches b ON b.id=o.batch_id WHERE o.id=?`,
        )
        .get(operationId) as { state: string; account_id: string } | undefined;
      const auth = db
        .prepare('SELECT state FROM whatsapp_send_authorizations WHERE id=? AND operation_id=?')
        .get(authorizationId, operationId) as { state: string } | undefined;
      if (!row || row.state !== 'prepared' || auth?.state !== 'prepared') return null;
      db.prepare("UPDATE whatsapp_send_authorizations SET state='settled',outcome_json=? WHERE id=?").run(
        JSON.stringify({ operationId, state: 'failed-before-dispatch', code }),
        authorizationId,
      );
      db.prepare(
        "UPDATE whatsapp_send_operations SET state='failed-before-dispatch',error_code=?,updated_at=? WHERE id=?",
      ).run(code, now, operationId);
      return getWhatsappOperation(db, row.account_id, operationId)!;
    })
    .immediate();
}

function validGroupResult(result: WhatsappGroupCreationResult, nativeId: string, members: string[]): boolean {
  const approved = new Set(members);
  const reported = new Set<string>();
  if (
    result.groupJid !== nativeId ||
    !/^[A-Za-z0-9._:-]{1,128}@g\.us$/.test(nativeId) ||
    result.members.length !== approved.size
  )
    return false;
  for (const member of result.members) {
    if (
      !approved.has(member.jid) ||
      reported.has(member.jid) ||
      !/^[A-Za-z0-9._:-]{1,128}@(s\.whatsapp\.net|lid)$/.test(member.jid) ||
      !['added', 'failed'].includes(member.state) ||
      !(member.code === null || (typeof member.code === 'string' && member.code.length <= 128))
    )
      return false;
    reported.add(member.jid);
  }
  return true;
}
export function settleWhatsappOperation(
  db: Db,
  operationId: string,
  outcome: WhatsappOperationOutcome,
  now: number,
): WhatsappOperation {
  return db
    .transaction(() => {
      const owner = db
        .prepare(
          `SELECT b.account_id FROM whatsapp_send_operations o
          JOIN whatsapp_send_batches b ON b.id=o.batch_id WHERE o.id=?`,
        )
        .get(operationId) as { account_id: string } | undefined;
      const current = owner ? getWhatsappOperation(db, owner.account_id, operationId) : null;
      const exactResolution =
        current?.state === 'uncertain' && (outcome.state === 'sent' || outcome.state === 'failed-before-dispatch');
      if (
        !owner ||
        !current ||
        outcome.operationId !== operationId ||
        (!['sending', 'uploading'].includes(current.state) && !exactResolution)
      )
        throw new Error('whatsapp-send-settlement-invalid');
      const auth = db
        .prepare(
          "SELECT id,state FROM whatsapp_send_authorizations WHERE operation_id=? AND state IN ('claimed','settled') ORDER BY ordinal DESC LIMIT 1",
        )
        .get(operationId) as { id: string; state: string } | undefined;
      if (!auth || (auth.state !== 'claimed' && !exactResolution)) throw new Error('whatsapp-send-not-authorized');
      if (outcome.state === 'sent') {
        const groupPart =
          current.kind === 'create-group'
            ? (db.prepare('SELECT part_json FROM whatsapp_send_operations WHERE id=?').get(operationId) as {
                part_json: string;
              })
            : null;
        const approvedMembers = groupPart ? (JSON.parse(groupPart.part_json) as { members: string[] }).members : [];
        if (
          !outcome.nativeMessageId ||
          (current.kind === 'create-group' &&
            (!outcome.groupResult ||
              !validGroupResult(outcome.groupResult, outcome.nativeMessageId, approvedMembers))) ||
          (current.kind !== 'create-group' && outcome.groupResult)
        )
          throw new Error('whatsapp-send-receipt-mismatch');
        db.prepare(
          `UPDATE whatsapp_send_operations SET state='sent',native_message_id=?,error_code=NULL,
        synchronization_pending=?,result_json=?,updated_at=? WHERE id=?`,
        ).run(
          outcome.nativeMessageId,
          Number(outcome.synchronizationPending),
          outcome.groupResult ? JSON.stringify(outcome.groupResult) : null,
          now,
          operationId,
        );
        completeWhatsappDraftIfSent(db, operationId);
      } else {
        if (!outcome.code || outcome.code.length > 128) throw new Error('whatsapp-send-outcome-invalid');
        db.prepare('UPDATE whatsapp_send_operations SET state=?,error_code=?,updated_at=? WHERE id=?').run(
          outcome.state,
          outcome.code,
          now,
          operationId,
        );
      }
      // A later read-only Check resolves the operation, not the original settled authorization decision.
      // Keep its first outcome byte-for-byte while still settling a newly claimed authorization once.
      if (outcome.state !== 'uploading' && !(exactResolution && auth.state === 'settled'))
        db.prepare("UPDATE whatsapp_send_authorizations SET state='settled',outcome_json=? WHERE id=?").run(
          JSON.stringify(outcome),
          auth.id,
        );
      return getWhatsappOperation(db, owner.account_id, operationId)!;
    })
    .immediate();
}
