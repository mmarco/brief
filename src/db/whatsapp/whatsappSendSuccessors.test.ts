import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { activateWhatsapp, createPairingStore } from './whatsappAccounts';
import { acceptWhatsappSend, claimWhatsappOperation, settleWhatsappOperation } from './whatsappSendAttempts';
import { getWhatsappBatch, getWhatsappOperation, listWhatsappBatches } from './whatsappSendReads';
import { getWhatsappOperationExecution } from './whatsappSendExecution';
import { saveWhatsappPreparation } from './whatsappSendPreparation';
import { runWhatsappSendWorker } from '../../main/workers/whatsappSendWorker';
import {
  retryWhatsappOperation,
  authorizeWhatsappRemaining,
  cancelWhatsappRemaining,
  resolveWhatsappGroupUncertainty,
} from './whatsappSendSuccessors';

let db: Db;
let accountId: string;
let generation: number;
let storeBinding: string;
const own = '14155552699@s.whatsapp.net';
const peer = '14155552671@s.whatsapp.net';

beforeEach(() => {
  db = open(':memory:');
  const store = createPairingStore(db, 1);
  storeBinding = store.store_epoch;
  const account = activateWhatsapp(db, {
    e164: '+14155552699',
    storeId: store.store_id,
    ownJid: own,
    lowerBound: 0,
    now: 1,
  });
  accountId = account.id;
  generation = account.generation;
  db.prepare(
    "INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,created_at,updated_at) VALUES('draft',?,'whatsapp',?,NULL,'Hello',1,1,1)",
  ).run(accountId, peer);
  saveWhatsappPreparation(
    db,
    'draft',
    1,
    {
      version: 1,
      recipientProofs: [],
      conversationJid: peer,
      group: null,
      quote: null,
      mentions: [],
    },
    2,
  );
});
afterEach(() => db.close());

function accepted() {
  return acceptWhatsappSend(
    db,
    {
      draftId: 'draft',
      revision: 2,
      accountId,
      accountJid: own,
      accountGeneration: generation,
      storeBinding,
      targetJid: peer,
      text: 'Hello',
      mentions: [],
      quote: null,
      files: [],
    },
    3,
  );
}

function failBeforeDispatch(operationId: string, at = 4) {
  const authorization = getWhatsappOperationExecution(db, accountId, operationId)!.authorization!.id;
  claimWhatsappOperation(db, operationId, authorization, at);
  settleWhatsappOperation(
    db,
    operationId,
    {
      state: 'failed-before-dispatch',
      operationId,
      code: 'fixture-before-dispatch',
    },
    at + 1,
  );
}

it('lists retry status under its effective origin through remount paging and after draft discard', () => {
  const first = accepted();
  const origin = first.operations[0]!;
  failBeforeDispatch(origin.id);
  const retry = retryWhatsappOperation(
    db,
    { accountId, operationId: origin.id, requestId: 'retry-visible', duplicateRiskApproved: false },
    6,
  );
  const page = listWhatsappBatches(db, { accountId, draftId: 'draft', limit: 1 });
  expect(page.rows.map((batch) => [batch.id, batch.draftId])).toEqual([[retry.id, 'draft']]);
  expect(page.nextCursor).not.toBeNull();
  expect(listWhatsappBatches(db, { accountId, draftId: 'draft', limit: 1, cursor: page.nextCursor! }).rows[0]?.id).toBe(
    first.id,
  );
  expect(listWhatsappBatches(db, { accountId: 'another-account', draftId: 'draft' }).rows).toEqual([]);
  db.prepare("DELETE FROM chat_drafts WHERE id='draft'").run();
  expect(listWhatsappBatches(db, { accountId, draftId: 'draft' }).rows.map((batch) => batch.id)).toEqual([
    retry.id,
    first.id,
  ]);
});

it('creates immutable one-part successors with a logical origin after discard, and idempotent retry requests', () => {
  const first = accepted();
  const origin = first.operations[0]!;
  failBeforeDispatch(origin.id);
  db.prepare("DELETE FROM chat_drafts WHERE id='draft'").run();
  const second = retryWhatsappOperation(
    db,
    {
      accountId,
      operationId: origin.id,
      requestId: 'retry-1',
      duplicateRiskApproved: false,
    },
    6,
  );
  expect(second.draftId).toBe('draft');
  expect(second.revision).toBe(2);
  expect(second.operations).toHaveLength(1);
  expect(second.operations[0]!.requestDigest).toBe(origin.requestDigest);
  expect(getWhatsappOperationExecution(db, accountId, second.operations[0]!.id)?.recipientTargetKind).toBe(
    'existing-conversation',
  );
  expect(second.operations[0]!.id).not.toBe(origin.id);
  expect(second.operations[0]!.lineage).toEqual({
    rootOperationId: origin.id,
    parentOperationId: origin.id,
    attemptOrdinal: 1,
  });
  expect(getWhatsappOperation(db, accountId, origin.id)?.state).toBe('failed-before-dispatch');
  expect(db.prepare('SELECT 1 FROM chat_drafts WHERE id=?').get(second.id)).toBeUndefined();
  expect(
    retryWhatsappOperation(
      db,
      {
        accountId,
        operationId: origin.id,
        requestId: 'retry-1',
        duplicateRiskApproved: false,
      },
      7,
    ).id,
  ).toBe(second.id);
  expect(() =>
    retryWhatsappOperation(
      db,
      {
        accountId,
        operationId: origin.id,
        requestId: 'different',
        duplicateRiskApproved: false,
      },
      8,
    ),
  ).toThrow('whatsapp-send-stale-successor');
  expect(getWhatsappBatch(db, 'another-account', second.id)).toBeNull();

  const child = second.operations[0]!;
  failBeforeDispatch(child.id, 9);
  const third = retryWhatsappOperation(
    db,
    {
      accountId,
      operationId: child.id,
      requestId: 'retry-2',
      duplicateRiskApproved: false,
    },
    11,
  );
  expect(third.draftId).toBe('draft');
  expect(third.operations[0]!.id).not.toBe(child.id);
  expect(third.operations[0]!.lineage).toEqual({
    rootOperationId: origin.id,
    parentOperationId: child.id,
    attemptOrdinal: 2,
  });
  expect(() =>
    retryWhatsappOperation(
      db,
      {
        accountId,
        operationId: origin.id,
        requestId: 'retry-3',
        duplicateRiskApproved: false,
      },
      12,
    ),
  ).toThrow('whatsapp-send-stale-successor');
});

it('requires explicit duplicate-risk authority for an uncertain successor and rejects Sent retry', () => {
  const first = accepted();
  const origin = first.operations[0]!;
  const auth = getWhatsappOperationExecution(db, accountId, origin.id)!.authorization!.id;
  claimWhatsappOperation(db, origin.id, auth, 4);
  settleWhatsappOperation(db, origin.id, { state: 'uncertain', operationId: origin.id, code: 'lost' }, 5);
  expect(() =>
    retryWhatsappOperation(
      db,
      {
        accountId,
        operationId: origin.id,
        requestId: 'without-risk',
        duplicateRiskApproved: false,
      },
      6,
    ),
  ).toThrow('whatsapp-send-duplicate-risk-required');
  const retry = retryWhatsappOperation(
    db,
    {
      accountId,
      operationId: origin.id,
      requestId: 'with-risk',
      duplicateRiskApproved: true,
    },
    7,
  );
  expect(retry.operations).toHaveLength(1);
  expect(getWhatsappOperation(db, accountId, origin.id)?.state).toBe('uncertain');
  const next = retry.operations[0]!;
  const nextAuth = getWhatsappOperationExecution(db, accountId, next.id)!.authorization!.id;
  claimWhatsappOperation(db, next.id, nextAuth, 8);
  settleWhatsappOperation(
    db,
    next.id,
    {
      state: 'sent',
      operationId: next.id,
      nativeMessageId: 'native-retry',
      synchronizationPending: true,
    },
    9,
  );
  expect(() =>
    retryWhatsappOperation(
      db,
      {
        accountId,
        operationId: next.id,
        requestId: 'retry-sent',
        duplicateRiskApproved: true,
      },
      10,
    ),
  ).toThrow('whatsapp-send-retry-sent');
  expect(getWhatsappOperation(db, accountId, origin.id)?.nativeMessageId).toBeNull();
});

it('authorizes send remaining only after the previous exact slot is Sent, idempotently', () => {
  const first = accepted();
  const origin = first.operations[0]!;
  const approval = authorizeWhatsappRemaining(
    db,
    {
      accountId,
      batchId: first.id,
      operationId: origin.id,
      requestId: 'remain-1',
    },
    4,
  );
  expect(approval.operationId).toBe(origin.id);
  expect(
    authorizeWhatsappRemaining(
      db,
      {
        accountId,
        batchId: first.id,
        operationId: origin.id,
        requestId: 'remain-1',
      },
      5,
    ).authorizationId,
  ).toBe(approval.authorizationId);
});

it('cancels only still-prepared parts and retains completed outcomes', () => {
  const batch = accepted();
  const completed = batch.operations[0]!;
  const auth = getWhatsappOperationExecution(db, accountId, completed.id)!.authorization!.id;
  claimWhatsappOperation(db, completed.id, auth, 4);
  settleWhatsappOperation(
    db,
    completed.id,
    {
      state: 'sent',
      operationId: completed.id,
      nativeMessageId: 'sent-1',
      synchronizationPending: true,
    },
    5,
  );
  const row = db.prepare('SELECT part_json FROM whatsapp_send_operations WHERE id=?').get(completed.id) as {
    part_json: string;
  };
  db.prepare(
    `INSERT INTO whatsapp_send_operations
    (id,batch_id,part_index,kind,request_digest,part_json,state,created_at,updated_at)
    VALUES('next',?,1,'text',?,?,'prepared',5,5)`,
  ).run(batch.id, completed.requestDigest, row.part_json);
  db.prepare(
    `INSERT INTO whatsapp_send_authorizations(id,operation_id,ordinal,state,created_at)
    VALUES('next-auth','next',1,'prepared',5)`,
  ).run();
  const cancelled = cancelWhatsappRemaining(
    db,
    {
      accountId,
      batchId: batch.id,
      requestId: 'cancel-1',
    },
    6,
  );
  expect(cancelled.operations[0]!.state).toBe('sent');
  expect(cancelled.operations[1]!.state).toBe('cancelled');
  expect(getWhatsappOperationExecution(db, accountId, 'next')?.authorization?.state).toBe('settled');
  expect(
    cancelWhatsappRemaining(
      db,
      {
        accountId,
        batchId: batch.id,
        requestId: 'cancel-1',
      },
      7,
    ).operations[0]!.nativeMessageId,
  ).toBe('sent-1');
});

it('binds an uncertain group creation to a selected held group without fabricating helper success', () => {
  const groupJid = '123456@g.us';
  const other = '14155552672@s.whatsapp.net';
  db.prepare('INSERT INTO whatsapp_chats(account_id,chat_jid,kind,name) VALUES(?,?,?,?)').run(
    accountId,
    groupJid,
    'group',
    'Family',
  );
  db.prepare(
    "INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,created_at,updated_at) VALUES('group-draft',?,'whatsapp',NULL,NULL,'',1,1,1)",
  ).run(accountId);
  const proofs = [peer, other].map((jid) => ({
    proofKind: 'new-number' as const,
    accountId,
    accountGeneration: generation,
    storeBinding,
    selectedIdentity: `+${jid.split('@')[0]}`,
    normalizedPhone: `+${jid.split('@')[0]}`,
    verifiedJid: jid,
    verifiedAliases: [jid],
    draftRevision: 2,
    verifiedAt: 2,
  }));
  saveWhatsappPreparation(
    db,
    'group-draft',
    1,
    {
      version: 1,
      recipientProofs: proofs,
      conversationJid: null,
      group: { name: 'Family', members: [peer, other] },
      quote: null,
      mentions: [],
    },
    2,
  );
  const batch = acceptWhatsappSend(
    db,
    {
      kind: 'create-group',
      draftId: 'group-draft',
      revision: 2,
      accountId,
      accountJid: own,
      accountGeneration: generation,
      storeBinding,
      name: 'Family',
      members: [peer, other],
    },
    3,
  );
  const operation = batch.operations[0]!;
  const auth = getWhatsappOperationExecution(db, accountId, operation.id)!.authorization!.id;
  claimWhatsappOperation(db, operation.id, auth, 4);
  settleWhatsappOperation(
    db,
    operation.id,
    {
      state: 'uncertain',
      operationId: operation.id,
      code: 'lost',
    },
    5,
  );
  const selected = resolveWhatsappGroupUncertainty(
    db,
    {
      accountId,
      operationId: operation.id,
      selectedGroupJid: groupJid,
      requestId: 'choose-1',
    },
    6,
  );
  expect(selected.selectedGroupJid).toBe(groupJid);
  expect(
    resolveWhatsappGroupUncertainty(
      db,
      {
        accountId,
        operationId: operation.id,
        selectedGroupJid: groupJid,
        requestId: 'choose-1',
      },
      7,
    ),
  ).toEqual(selected);
  expect(getWhatsappOperation(db, accountId, operation.id)?.state).toBe('uncertain');
  expect(getWhatsappOperation(db, accountId, operation.id)?.nativeMessageId).toBeNull();
  expect(() =>
    resolveWhatsappGroupUncertainty(
      db,
      {
        accountId: 'other',
        operationId: operation.id,
        selectedGroupJid: groupJid,
        requestId: 'choose-2',
      },
      8,
    ),
  ).toThrow('whatsapp-send-group-resolution-invalid');
});

it('routes explicit worker cancellation to the immutable batch without helper dispatch', async () => {
  const batch = accepted();
  const operation = batch.operations[0]!;
  const result = await runWhatsappSendWorker(
    db,
    {
      action: 'cancel',
      operationId: operation.id,
      requestId: 'cancel-worker',
    },
    {
      accountId,
      accountJid: own,
      accountGeneration: generation,
      storeBinding,
      storeDir: '/unused',
      binaryPath: '/unused',
      draftFileRoot: '/unused',
    },
    {
      client: {
        executeOperation: async () => {
          throw Error('cancel sent');
        },
        operationStatus: async () => {
          throw Error('cancel checked');
        },
      },
    },
  );
  expect(result.state).toBe('cancelled');
  expect(getWhatsappOperation(db, accountId, operation.id)?.state).toBe('cancelled');
});

it('records a user selected existing group without turning an uncertain creation into success', () => {
  const groupJid = '123456@g.us';
  db.prepare('INSERT INTO whatsapp_chats(account_id,chat_jid,kind,name) VALUES(?,?,?,?)').run(
    accountId,
    groupJid,
    'group',
    'Family',
  );
  const batch = accepted();
  const operation = batch.operations[0]!;
  const auth = getWhatsappOperationExecution(db, accountId, operation.id)!.authorization!.id;
  claimWhatsappOperation(db, operation.id, auth, 4);
  settleWhatsappOperation(
    db,
    operation.id,
    {
      state: 'uncertain',
      operationId: operation.id,
      code: 'lost',
    },
    5,
  );
  expect(() =>
    resolveWhatsappGroupUncertainty(
      db,
      {
        accountId,
        operationId: operation.id,
        selectedGroupJid: groupJid,
        requestId: 'choose-1',
      },
      6,
    ),
  ).toThrow('whatsapp-send-group-resolution-invalid');
});
