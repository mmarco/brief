import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { activateWhatsapp, createPairingStore, whatsappStoreFor } from './whatsappAccounts';
import { acceptWhatsappSend, claimWhatsappOperation, settleWhatsappOperation } from './whatsappSendAttempts';
import {
  getWhatsappOperationExecution,
  recordWhatsappHelperObservation,
  recordWhatsappWireRequest,
  validateWhatsappAcceptedOperation,
} from './whatsappSendExecution';
import { getWhatsappBatch, getWhatsappOperation, listWhatsappBatches } from './whatsappSendReads';
import { retryWhatsappOperation } from './whatsappSendSuccessors';
import { chatReads } from '../chat/chatReads';
import { publishWhatsappCreatedGroup } from './whatsappChatCatalog';
import {
  buildWhatsappHelperRequest,
  mirrorWhatsappOperationReceipts,
  runWhatsappSendWorker,
} from '../../main/workers/whatsappSendWorker';
import { publishWhatsappSend } from '../../main/workers/whatsappSendPublication';
import { setSourceEnabled } from '../source/sourceAccounts';
import { saveWhatsappPreparation } from './whatsappSendPreparation';
import { validateWhatsappGroupDraftProofs } from './whatsappPreparedDraft';
import { prepareChatDraftRecipients } from '../chat/chatRecipients';
import { mapWhatsappMessage } from '../../connectors/whatsapp/source-mapper';
import { SourceIngestion } from '../../index/sourceIngestion';
import { whatsappRepository } from './whatsapp';
import { beginSourceOperation } from '../source/sourceAccounts';
import { setDefaultLevels } from '../contacts/contactGroups';
import { listInboxSource } from '../source/sourceInspection';
import { readSourceRecords } from '../source/sourceRecords';
import { whatsappNativeKey } from '../../source/payloads/whatsapp';
import type { WhatsappSendSnapshot, WhatsappCreateGroupSnapshot } from '../../shared/web/whatsappSend';
import { validateWhatsappSendResult } from '../../shared/web/whatsappSend';

let db: Db;
let accountId: string;
let storeBinding: string;
let generation: number;
const own = '14155552699@s.whatsapp.net';
const peer = '14155552671@s.whatsapp.net';
const heldProof = (nativeId: string, revision: number) => {
  db.prepare('INSERT OR IGNORE INTO whatsapp_chats(account_id,chat_jid,kind,name) VALUES(?,?,?,?)').run(
    accountId,
    nativeId,
    'direct',
    nativeId,
  );
  db.prepare(
    'INSERT OR IGNORE INTO whatsapp_chat_members(account_id,chat_jid,ordinal,jid,kind,value,name) VALUES(?,?,?,?,?,?,NULL)',
  ).run(accountId, nativeId, 0, nativeId, 'phone', `+${nativeId.split('@')[0]}`);
  const held = prepareChatDraftRecipients(db, [
    {
      source: 'whatsapp',
      accountId,
      nativeId,
      kind: 'phone',
      label: nativeId,
      contactId: null,
    },
  ])[0]!;
  return {
    proofKind: 'held' as const,
    accountId,
    accountGeneration: generation,
    storeBinding,
    selectedIdentity: nativeId,
    normalizedPhone: null,
    verifiedJid: nativeId,
    verifiedAliases: [],
    draftRevision: revision,
    verifiedAt: 2,
    localRecipient: held.recipient,
    localWitness: held.witness,
  };
};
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
const snapshot = (): WhatsappSendSnapshot => ({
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
});

const selfSnapshot = (): WhatsappSendSnapshot => {
  db.prepare(
    "INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,created_at,updated_at) VALUES('self-draft',?,'whatsapp',?,NULL,'Hello',1,1,1)",
  ).run(accountId, own);
  saveWhatsappPreparation(
    db,
    'self-draft',
    1,
    {
      version: 1,
      recipientProofs: [],
      conversationJid: own,
      group: null,
      quote: null,
      mentions: [],
    },
    2,
  );
  return { ...snapshot(), draftId: 'self-draft', targetJid: own };
};

it('freezes every approved group recipient proof independently of the origin draft', () => {
  const other = '14155552672@s.whatsapp.net';
  db.prepare(
    "INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,created_at,updated_at) VALUES('group-frozen',?,'whatsapp',NULL,NULL,'',1,1,1)",
  ).run(accountId);
  const group: WhatsappCreateGroupSnapshot = {
    kind: 'create-group',
    draftId: 'group-frozen',
    revision: 2,
    accountId,
    accountJid: own,
    accountGeneration: generation,
    storeBinding,
    name: 'Family',
    members: [peer, other],
  };
  saveWhatsappPreparation(
    db,
    'group-frozen',
    1,
    {
      version: 1,
      recipientProofs: [heldProof(peer, 2), heldProof(other, 2)],
      conversationJid: null,
      group: { name: 'Family', members: [peer, other] },
      quote: null,
      mentions: [],
    },
    2,
  );
  const accepted = acceptWhatsappSend(db, group, 3);
  db.prepare("DELETE FROM chat_drafts WHERE id='group-frozen'").run();
  const execution = getWhatsappOperationExecution(db, accountId, accepted.operations[0]!.id);
  expect(execution?.recipientProofs.map((proof) => proof.verifiedJid)).toEqual([peer, other]);
  expect(getWhatsappOperationExecution(db, 'foreign-account', accepted.operations[0]!.id)).toBeNull();
  db.prepare('UPDATE whatsapp_send_batches SET recipient_proofs_json=? WHERE id=?').run(
    JSON.stringify([execution!.recipientProofs[0]]),
    accepted.id,
  );
  expect(() => validateWhatsappAcceptedOperation(db, accountId, accepted.operations[0]!.id)).toThrow(
    'whatsapp-send-accepted-proof-missing',
  );
});

it('validates an accepted first part from frozen authority after the draft changes', () => {
  const accepted = acceptWhatsappSend(db, snapshot(), 3);
  db.prepare("UPDATE chat_drafts SET body='later edit',revision=revision+1 WHERE id='draft'").run();
  const operationId = accepted.operations[0]!.id;
  expect(() => validateWhatsappAcceptedOperation(db, accountId, operationId)).not.toThrow();
  db.prepare("DELETE FROM chat_drafts WHERE id='draft'").run();
  expect(() => validateWhatsappAcceptedOperation(db, accountId, operationId)).not.toThrow();
});

it('fails closed when an accepted new conversation loses its frozen selected proof', () => {
  db.prepare(
    "INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,created_at,updated_at) VALUES('new-dm',?,'whatsapp',NULL,NULL,'Hello',1,1,1)",
  ).run(accountId);
  saveWhatsappPreparation(
    db,
    'new-dm',
    1,
    {
      version: 1,
      recipientProofs: [
        {
          proofKind: 'new-number',
          accountId,
          accountGeneration: generation,
          storeBinding,
          selectedIdentity: '+14155552671',
          normalizedPhone: '+14155552671',
          verifiedJid: peer,
          verifiedAliases: [peer],
          draftRevision: 2,
          verifiedAt: 2,
        },
      ],
      conversationJid: null,
      group: null,
      quote: null,
      mentions: [],
    },
    2,
  );
  const accepted = acceptWhatsappSend(db, { ...snapshot(), draftId: 'new-dm' }, 3);
  const operationId = accepted.operations[0]!.id;
  db.prepare('UPDATE whatsapp_send_batches SET recipient_proofs_json=? WHERE id=?').run('[]', accepted.id);
  db.prepare("DELETE FROM chat_drafts WHERE id='new-dm'").run();
  expect(() => validateWhatsappAcceptedOperation(db, accountId, operationId)).toThrow(
    'whatsapp-send-accepted-proof-missing',
  );
});

it('blocks fresh legacy acceptance while exact claimed status can still settle without redispatch', async () => {
  const accepted = acceptWhatsappSend(db, snapshot(), 3);
  const id = accepted.operations[0]!.id;
  const auth = getWhatsappOperationExecution(db, accountId, id)!.authorization!.id;
  const context = {
    accountId,
    accountJid: own,
    accountGeneration: generation,
    storeBinding,
    storeDir: '/unused',
    binaryPath: '/unused',
    draftFileRoot: '/unused',
  };
  db.prepare("UPDATE whatsapp_send_batches SET recipient_target_kind='legacy' WHERE id=?").run(accepted.id);
  expect(() => validateWhatsappAcceptedOperation(db, accountId, id)).toThrow('whatsapp-send-accepted-proof-missing');
  db.prepare("UPDATE whatsapp_send_batches SET recipient_target_kind='existing-conversation' WHERE id=?").run(
    accepted.id,
  );
  let sends = 0;
  let digest = '';
  expect(
    (
      await runWhatsappSendWorker(db, { action: 'execute', operationId: id, authorizationId: auth }, context, {
        client: {
          executeOperation: async (request) => {
            sends++;
            digest = request.requestDigest!;
            throw Error('response lost');
          },
          operationStatus: async () => {
            throw Error('unexpected status');
          },
        },
      })
    ).state,
  ).toBe('uncertain');
  db.prepare("UPDATE whatsapp_send_batches SET recipient_target_kind='legacy' WHERE id=?").run(accepted.id);
  expect(
    (
      await runWhatsappSendWorker(db, { action: 'check', operationId: id }, context, {
        client: {
          executeOperation: async () => {
            throw Error('second send');
          },
          operationStatus: async () => ({
            operationId: id,
            requestDigest: digest,
            state: 'acknowledged' as const,
            nativeId: 'native-legacy-status',
            envelope: {
              kind: 'text',
              accountJid: own,
              nativeId: 'native-legacy-status',
              chatJid: peer,
              senderJid: own,
              serverTimestamp: '2026-10-16T20:00:00Z',
              wireMessage: {},
            },
          }),
        },
      })
    ).state,
  ).toBe('sent');
  expect(sends).toBe(1);
});

it('rejects an accepted held recipient when its current local witness disappears', () => {
  const other = '14155552672@s.whatsapp.net';
  db.prepare(
    "INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,created_at,updated_at) VALUES('held-group',?,'whatsapp',NULL,NULL,'',1,1,1)",
  ).run(accountId);
  saveWhatsappPreparation(
    db,
    'held-group',
    1,
    {
      version: 1,
      recipientProofs: [heldProof(peer, 2), heldProof(other, 2)],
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
      draftId: 'held-group',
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
  db.prepare('DELETE FROM whatsapp_chat_members WHERE account_id=? AND chat_jid=?').run(accountId, other);
  expect(() => validateWhatsappAcceptedOperation(db, accountId, batch.operations[0]!.id)).toThrow(
    'chat-recipient-unavailable',
  );
});

it.each(['conflict', 'unavailable', 'binding-change'] as const)(
  'refuses a frozen group member when live number verification is %s',
  async (condition) => {
    const other = '14155552672@s.whatsapp.net';
    db.prepare(
      "INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,created_at,updated_at) VALUES('verify-group',?,'whatsapp',NULL,NULL,'',1,1,1)",
    ).run(accountId);
    saveWhatsappPreparation(
      db,
      'verify-group',
      1,
      {
        version: 1,
        recipientProofs: [
          heldProof(peer, 2),
          {
            proofKind: 'new-number',
            accountId,
            accountGeneration: generation,
            storeBinding,
            selectedIdentity: '+14155552672',
            normalizedPhone: '+14155552672',
            verifiedJid: other,
            verifiedAliases: [other],
            draftRevision: 2,
            verifiedAt: 2,
          },
        ],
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
        draftId: 'verify-group',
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
    const operationId = batch.operations[0]!.id;
    const authorizationId = getWhatsappOperationExecution(db, accountId, operationId)!.authorization!.id;
    let checks = 0;
    let sends = 0;
    const context = {
      accountId,
      accountJid: own,
      accountGeneration: generation,
      storeBinding,
      storeDir: '/unused',
      binaryPath: '/unused',
      draftFileRoot: '/unused',
    };
    const client = {
      verifyRecipients: async () => {
        checks++;
        if (condition === 'binding-change')
          db.prepare('UPDATE source_connections SET generation=generation+1 WHERE account_id=?').run(accountId);
        return {
          protocolVersion: 1 as const,
          accountJid: own,
          storeBinding,
          phone: '14155552672',
          verified: condition !== 'unavailable',
          targetJid: condition === 'conflict' ? '14155552673@s.whatsapp.net' : other,
          phoneJid: other,
        };
      },
      executeOperation: async () => {
        sends++;
        throw Error('unexpected dispatch');
      },
      operationStatus: async () => {
        throw Error('unexpected status');
      },
    };
    await expect(
      runWhatsappSendWorker(db, { action: 'execute', operationId, authorizationId }, context, { client }),
    ).rejects.toThrow();
    expect(checks).toBe(1);
    expect(sends).toBe(0);
    expect(getWhatsappOperation(db, accountId, operationId)?.state).toBe('prepared');
    expect(
      db.prepare('SELECT count(*) AS n FROM whatsapp_send_wire_requests WHERE operation_id=?').get(operationId),
    ).toEqual({ n: 0 });
  },
);

it('dispatches a frozen group only after its selected new-number member still verifies exactly', async () => {
  const other = '14155552672@s.whatsapp.net';
  db.prepare(
    "INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,created_at,updated_at) VALUES('valid-group',?,'whatsapp',NULL,NULL,'',1,1,1)",
  ).run(accountId);
  saveWhatsappPreparation(
    db,
    'valid-group',
    1,
    {
      version: 1,
      recipientProofs: [
        heldProof(peer, 2),
        {
          proofKind: 'new-number',
          accountId,
          accountGeneration: generation,
          storeBinding,
          selectedIdentity: '+14155552672',
          normalizedPhone: '+14155552672',
          verifiedJid: other,
          verifiedAliases: [other],
          draftRevision: 2,
          verifiedAt: 2,
        },
      ],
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
      draftId: 'valid-group',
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
  const operationId = batch.operations[0]!.id;
  const authorizationId = getWhatsappOperationExecution(db, accountId, operationId)!.authorization!.id;
  let checks = 0;
  let sends = 0;
  const context = {
    accountId,
    accountJid: own,
    accountGeneration: generation,
    storeBinding,
    storeDir: '/unused',
    binaryPath: '/unused',
    draftFileRoot: '/unused',
  };
  const client = {
    verifyRecipients: async () => {
      checks++;
      return {
        protocolVersion: 1 as const,
        accountJid: own,
        storeBinding,
        phone: '14155552672',
        verified: true,
        targetJid: other,
        phoneJid: other,
      };
    },
    executeOperation: async (request: { requestDigest?: string }) => {
      sends++;
      return {
        operationId,
        requestDigest: request.requestDigest!,
        state: 'acknowledged' as const,
        nativeId: '120363123@g.us',
        envelope: {
          kind: 'create-group',
          accountJid: own,
          jid: '120363123@g.us',
          name: 'Family',
          createdAt: '2026-10-16T20:00:00Z',
          participants: [
            { jid: peer, error: 0 },
            { jid: other, error: 0 },
          ],
        },
      };
    },
    operationStatus: async () => {
      throw Error('unexpected status');
    },
  };
  expect(
    (await runWhatsappSendWorker(db, { action: 'execute', operationId, authorizationId }, context, { client })).state,
  ).toBe('sent');
  expect(checks).toBe(1);
  expect(sends).toBe(1);
});

it('publishes exact partial group membership and leaves an incomplete helper group outcome uncertain', async () => {
  const other = '14155552672@s.whatsapp.net';
  const context = {
    accountId,
    accountJid: own,
    accountGeneration: generation,
    storeBinding,
    storeDir: '/unused',
    binaryPath: '/unused',
    draftFileRoot: '/unused',
  };
  const publish = (ownDb: Db, operation: { id: string }) =>
    publishWhatsappSend(ownDb, operation.id, context, '/unused', new AbortController().signal);
  for (const [suffix, participants, expected] of [
    [
      'partial',
      [
        { jid: peer, error: 0 },
        { jid: other, error: 403 },
      ],
      'sent',
    ],
    ['incomplete', [{ jid: peer, error: 0 }], 'uncertain'],
  ] as const) {
    const draftId = `group-${suffix}`;
    const groupJid = suffix === 'partial' ? '120363123@g.us' : '120363124@g.us';
    db.prepare(
      'INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,created_at,updated_at) VALUES(?,?,' +
        "'whatsapp',NULL,NULL,'',1,1,1)",
    ).run(draftId, accountId);
    saveWhatsappPreparation(
      db,
      draftId,
      1,
      {
        version: 1,
        recipientProofs: [heldProof(peer, 2), heldProof(other, 2)],
        conversationJid: null,
        group: { name: 'Family', members: [peer, other] },
        quote: null,
        mentions: [],
      },
      2,
    );
    const accepted = acceptWhatsappSend(
      db,
      {
        kind: 'create-group',
        draftId,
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
    const operationId = accepted.operations[0]!.id;
    const authorizationId = getWhatsappOperationExecution(db, accountId, operationId)!.authorization!.id;
    const outcome = await runWhatsappSendWorker(db, { action: 'execute', operationId, authorizationId }, context, {
      client: {
        executeOperation: async (request) => ({
          operationId,
          requestDigest: request.requestDigest!,
          state: 'acknowledged' as const,
          nativeId: groupJid,
          envelope: {
            kind: 'create-group',
            accountJid: own,
            jid: groupJid,
            name: 'Family',
            createdAt: '2026-10-16T20:00:00Z',
            participants,
          },
        }),
        operationStatus: async () => {
          throw Error('unexpected status');
        },
      },
      publish,
    });
    expect(outcome.state).toBe(expected);
    if (suffix === 'partial') {
      expect(outcome.groupResult?.members).toEqual([
        { jid: peer, state: 'added', code: null },
        { jid: other, state: 'failed', code: '403' },
      ]);
      expect(
        db
          .prepare('SELECT name FROM whatsapp_created_group_catalog WHERE account_id=? AND group_jid=?')
          .get(accountId, groupJid),
      ).toEqual({ name: 'Family' });
    } else {
      expect(outcome.nativeMessageId).toBeNull();
      expect(
        db
          .prepare('SELECT 1 FROM whatsapp_created_group_catalog WHERE account_id=? AND group_jid=?')
          .get(accountId, groupJid),
      ).toBeUndefined();
    }
  }
});

it('journals exact helper wire identity and refuses mismatched observations', () => {
  const accepted = acceptWhatsappSend(db, snapshot(), 3);
  const id = accepted.operations[0]!.id;
  const auth = getWhatsappOperationExecution(db, accountId, id)!.authorization!.id;
  const digest = 'a'.repeat(64);
  const wire = {
    operationId: id,
    authorizationId: auth,
    accountJid: own,
    storeBinding,
    kind: 'text' as const,
    requestDigest: digest,
  };
  recordWhatsappWireRequest(db, accountId, id, auth, wire, digest, 4);
  expect(() =>
    recordWhatsappWireRequest(db, accountId, id, auth, { ...wire, requestDigest: 'b'.repeat(64) }, 'b'.repeat(64), 5),
  ).toThrow();
  claimWhatsappOperation(db, id, auth, 6);
  expect(() =>
    recordWhatsappHelperObservation(
      db,
      accountId,
      id,
      {
        operationId: id,
        state: 'acknowledged',
        requestDigest: 'b'.repeat(64),
        nativeId: 'native-1',
        envelope: {},
      },
      7,
    ),
  ).toThrow();
  recordWhatsappHelperObservation(
    db,
    accountId,
    id,
    {
      operationId: id,
      state: 'acknowledged',
      requestDigest: digest,
      nativeId: 'native-1',
      envelope: { kind: 'text' },
    },
    8,
  );
  const saved = db
    .prepare('SELECT receipt_json,native_envelope_json FROM whatsapp_send_receipts WHERE operation_id=?')
    .get(id) as {
    receipt_json: string;
    native_envelope_json: string;
  };
  expect(JSON.parse(saved.receipt_json).nativeId).toBe('native-1');
  expect(JSON.parse(saved.native_envelope_json)).toEqual({ kind: 'text' });
});

it('builds helper text bytes from an accepted batch after the draft is discarded', async () => {
  const accepted = acceptWhatsappSend(db, snapshot(), 3);
  db.prepare("DELETE FROM chat_drafts WHERE id='draft'").run();
  const id = accepted.operations[0]!.id;
  const execution = validateWhatsappAcceptedOperation(db, accountId, id);
  const wire = await buildWhatsappHelperRequest(db, execution, '/unused');
  expect(wire).toMatchObject({ kind: 'text', text: 'Hello', targetJid: peer, operationId: id });
  expect(wire.requestDigest).toMatch(/^[a-f0-9]{64}$/);
});

it('executes one accepted part and checks status without a second provider write', async () => {
  const accepted = acceptWhatsappSend(db, snapshot(), 3);
  const id = accepted.operations[0]!.id;
  const auth = getWhatsappOperationExecution(db, accountId, id)!.authorization!.id;
  let sends = 0;
  const client = {
    executeOperation: async (request: { operationId: string; requestDigest?: string }) => {
      sends++;
      return {
        operationId: request.operationId,
        requestDigest: request.requestDigest!,
        state: 'acknowledged' as const,
        nativeId: 'native-1',
        envelope: {
          kind: 'text',
          accountJid: own,
          nativeId: 'native-1',
          chatJid: peer,
          senderJid: own,
          serverTimestamp: '2026-10-16T20:00:00Z',
          wireMessage: {},
        },
      };
    },
    operationStatus: async () => ({ operationId: id, requestDigest: 'a'.repeat(64), state: 'uncertain' as const }),
  };
  const context = {
    accountId,
    accountJid: own,
    accountGeneration: generation,
    storeBinding,
    storeDir: '/unused',
    binaryPath: '/unused',
    draftFileRoot: '/unused',
  };
  const result = await runWhatsappSendWorker(
    db,
    { action: 'execute', operationId: id, authorizationId: auth },
    context,
    { client },
  );
  expect(result.state).toBe('sent');
  await runWhatsappSendWorker(db, { action: 'check', operationId: id }, context, { client });
  expect(sends).toBe(1);
});

it('recovers an ack after a lost execute response by exact read-only status', async () => {
  const accepted = acceptWhatsappSend(db, snapshot(), 3);
  const id = accepted.operations[0]!.id;
  const auth = getWhatsappOperationExecution(db, accountId, id)!.authorization!.id;
  let sends = 0;
  let digest = '';
  const client = {
    executeOperation: async (request: { requestDigest?: string }) => {
      sends++;
      digest = request.requestDigest!;
      throw Error('response lost');
    },
    operationStatus: async () => ({
      operationId: id,
      requestDigest: digest,
      state: 'acknowledged' as const,
      nativeId: 'native-after-crash',
      envelope: {
        kind: 'text',
        accountJid: own,
        nativeId: 'native-after-crash',
        chatJid: peer,
        senderJid: own,
        serverTimestamp: '2026-10-16T20:00:00Z',
        wireMessage: {},
      },
    }),
  };
  const context = {
    accountId,
    accountJid: own,
    accountGeneration: generation,
    storeBinding,
    storeDir: '/unused',
    binaryPath: '/unused',
    draftFileRoot: '/unused',
  };
  expect(
    (
      await runWhatsappSendWorker(db, { action: 'execute', operationId: id, authorizationId: auth }, context, {
        client,
      })
    ).state,
  ).toBe('uncertain');
  expect((await runWhatsappSendWorker(db, { action: 'check', operationId: id }, context, { client })).state).toBe(
    'sent',
  );
  expect(sends).toBe(1);
});

it('mirrors a post-crash helper receipt from the owned store without sending', async () => {
  const accepted = acceptWhatsappSend(db, snapshot(), 3);
  const id = accepted.operations[0]!.id;
  const auth = getWhatsappOperationExecution(db, accountId, id)!.authorization!.id;
  const context = {
    accountId,
    accountJid: own,
    accountGeneration: generation,
    storeBinding,
    storeDir: '/unused',
    binaryPath: '/unused',
    draftFileRoot: '/unused',
  };
  let digest = '';
  await runWhatsappSendWorker(db, { action: 'execute', operationId: id, authorizationId: auth }, context, {
    client: {
      executeOperation: async (request) => {
        digest = request.requestDigest!;
        throw Error('lost');
      },
      operationStatus: async () => {
        throw Error('unexpected status');
      },
    },
  });
  const mirrored = await mirrorWhatsappOperationReceipts(db, context, {
    reader: {
      briefOperation: () => ({
        operationId: id,
        authorizationId: auth,
        accountJid: own,
        storeBinding,
        requestDigest: digest,
        kind: 'text',
        state: 'acknowledged',
        nativeId: 'native-mirror',
        envelope: {
          kind: 'text',
          accountJid: own,
          nativeId: 'native-mirror',
          chatJid: peer,
          senderJid: own,
          serverTimestamp: '2026-10-16T20:00:00Z',
          wireMessage: {},
        },
        uploadFact: null,
        reason: null,
      }),
      close: () => {},
    },
  });
  expect(mirrored).toBe(1);
  expect(getWhatsappOperation(db, accountId, id)?.state).toBe('sent');
});

it('keeps an acknowledged created group in the catalog without inventing a message', () => {
  publishWhatsappCreatedGroup(db, {
    accountId,
    accountGeneration: generation,
    storeBinding,
    groupJid: '120363123@g.us',
    name: 'Family',
    members: [{ jid: peer, state: 'added', code: null }],
    receivedAt: 4,
  });
  expect(
    db.prepare("SELECT name FROM whatsapp_chats WHERE account_id=? AND chat_jid='120363123@g.us'").get(accountId),
  ).toEqual({ name: 'Family' });
  expect(
    db
      .prepare("SELECT count(*) AS count FROM whatsapp_messages WHERE account_id=? AND chat_jid='120363123@g.us'")
      .get(accountId),
  ).toEqual({ count: 0 });
});

it('confirms a self PN target only with the authenticated own LID and publishes under the PN chat', async () => {
  const lid = '9988776655@lid';
  const accepted = acceptWhatsappSend(db, selfSnapshot(), 3);
  const id = accepted.operations[0]!.id;
  const auth = getWhatsappOperationExecution(db, accountId, id)!.authorization!.id;
  const context = {
    accountId,
    accountJid: own,
    accountGeneration: generation,
    storeBinding,
    storeDir: '/unused',
    binaryPath: '/unused',
    draftFileRoot: '/unused',
  };
  let statuses = 0;
  const result = await runWhatsappSendWorker(
    db,
    { action: 'execute', operationId: id, authorizationId: auth },
    context,
    {
      client: {
        executeOperation: async (request) => ({
          operationId: id,
          requestDigest: request.requestDigest!,
          state: 'acknowledged' as const,
          nativeId: 'native-self',
          envelope: {
            kind: 'text',
            accountJid: own,
            nativeId: 'native-self',
            chatJid: lid,
            senderJid: `9988776655:1@lid`,
            serverTimestamp: '2026-10-16T20:00:00Z',
            wireMessage: { conversation: 'Hello' },
          },
        }),
        operationStatus: async () => {
          throw Error('unexpected status');
        },
        status: async () => {
          statuses++;
          return { authenticated: true, linkedJid: own, linkedLid: lid };
        },
      },
      publish: (ownDb, operation) =>
        publishWhatsappSend(ownDb, operation.id, context, '/unused', new AbortController().signal),
    },
  );
  expect(result.state).toBe('sent');
  expect(statuses).toBe(1);
  expect(whatsappStoreFor(db, accountId)?.own_lid).toBe(lid);
  expect(
    db.prepare("SELECT chat_jid FROM whatsapp_messages WHERE account_id=? AND message_id='native-self'").get(accountId),
  ).toEqual({ chat_jid: own });
  const receipt = db
    .prepare('SELECT native_envelope_json FROM whatsapp_send_receipts WHERE operation_id=?')
    .get(id) as { native_envelope_json: string };
  expect(JSON.parse(receipt.native_envelope_json)).toMatchObject({ chatJid: lid, senderJid: '9988776655:1@lid' });
  expect(
    db
      .prepare("SELECT count(*) AS n FROM whatsapp_messages WHERE account_id=? AND message_id='native-self'")
      .get(accountId),
  ).toEqual({ n: 1 });
  const before = db
    .prepare("SELECT record_id FROM whatsapp_messages WHERE account_id=? AND message_id='native-self'")
    .get(accountId) as { record_id: string };
  const acquired = mapWhatsappMessage(
    {
      rowid: 1,
      chat_jid: own,
      chat_kind: 'dm',
      chat_name: null,
      msg_id: 'native-self',
      sender_jid: own,
      sender_name: null,
      ts: Math.floor(Date.parse('2026-10-16T20:00:00Z') / 1_000),
      from_me: 1,
      text: 'Hello',
      quoted_msg_id: null,
      is_forwarded: 0,
      reaction_to_id: null,
      reaction_emoji: null,
      media_type: null,
      media_caption: null,
      filename: null,
      mime_type: null,
      downloadable: 0,
      file_length: null,
      media_unavailable_at: null,
      revoked: 0,
      deleted_for_me: 0,
      deleted_at: null,
      deletion_reason: null,
      payload_purged_at: null,
      edited: 0,
      edited_ts: 0,
      is_poll: 0,
    },
    { region: 'US', ownJid: own, ownLid: lid, chatName: null, members: [], name: () => null, reactions: [] },
  );
  expect(acquired?.nativeKey).toBe(whatsappNativeKey(own, 'native-self'));
  expect(acquired?.participants).toHaveLength(1);
  const stream = 'self-reimport';
  const sourceOperation = beginSourceOperation(db, accountId, stream);
  const current = readSourceRecords(db, accountId, [acquired!.nativeKey]).get(acquired!.nativeKey)!;
  new SourceIngestion(db, { whatsapp: whatsappRepository }, { limits: { records: 1, bytes: 1 << 20 } }).accept(
    {
      contractVersion: 1,
      source: 'whatsapp',
      accountId,
      streamId: stream,
      ingestionOperationId: sourceOperation.ingestion_operation_id!,
      generation,
      batchId: 'self-reimport-batch',
      sequence: 0,
      checkpoint: null,
      type: 'batch',
      terminal: true,
      mutations: [{ type: 'upsert', payload: acquired! }],
    },
    'available',
    new Map([[acquired!.nativeKey, current.revision]]),
  );
  expect(
    db
      .prepare("SELECT record_id FROM whatsapp_messages WHERE account_id=? AND message_id='native-self'")
      .get(accountId),
  ).toEqual(before);
  expect(
    db
      .prepare("SELECT count(*) AS n FROM whatsapp_messages WHERE account_id=? AND message_id='native-self'")
      .get(accountId),
  ).toEqual({ n: 1 });
});

it.each([
  ['wrong linked PN', { authenticated: true, linkedJid: peer, linkedLid: '9988776655@lid' }],
  ['wrong linked LID', { authenticated: true, linkedJid: own, linkedLid: '1122334455@lid' }],
  ['device linked LID', { authenticated: true, linkedJid: own, linkedLid: '9988776655:1@lid' }],
  ['nonnumeric linked LID', { authenticated: true, linkedJid: own, linkedLid: 'owned-lid@lid' }],
  ['unauthenticated', { authenticated: false, linkedJid: own, linkedLid: '9988776655@lid' }],
] as const)('leaves a self LID receipt uncertain with %s', async (_label, status) => {
  const accepted = acceptWhatsappSend(db, selfSnapshot(), 3);
  const id = accepted.operations[0]!.id;
  const auth = getWhatsappOperationExecution(db, accountId, id)!.authorization!.id;
  const context = {
    accountId,
    accountJid: own,
    accountGeneration: generation,
    storeBinding,
    storeDir: '/unused',
    binaryPath: '/unused',
    draftFileRoot: '/unused',
  };
  let sends = 0;
  const result = await runWhatsappSendWorker(
    db,
    { action: 'execute', operationId: id, authorizationId: auth },
    context,
    {
      client: {
        executeOperation: async (request) => {
          sends++;
          return {
            operationId: id,
            requestDigest: request.requestDigest!,
            state: 'acknowledged' as const,
            nativeId: 'native-self',
            envelope: {
              kind: 'text',
              accountJid: own,
              nativeId: 'native-self',
              chatJid: '9988776655@lid',
              senderJid: '9988776655:1@lid',
              serverTimestamp: '2026-10-16T20:00:00Z',
              wireMessage: { conversation: 'Hello' },
            },
          };
        },
        operationStatus: async () => {
          throw Error('unexpected status');
        },
        status: async () => status,
      },
    },
  );
  expect(result.state).toBe('uncertain');
  expect(sends).toBe(1);
  expect(whatsappStoreFor(db, accountId)?.own_lid).toBeNull();
  expect(
    db
      .prepare("SELECT count(*) AS n FROM whatsapp_messages WHERE account_id=? AND message_id='native-self'")
      .get(accountId),
  ).toEqual({ n: 0 });
});

it('recovers the one uncertain self text by explicit Check without a second dispatch', async () => {
  const accepted = acceptWhatsappSend(db, selfSnapshot(), 3);
  const id = accepted.operations[0]!.id;
  const auth = getWhatsappOperationExecution(db, accountId, id)!.authorization!.id;
  const context = {
    accountId,
    accountJid: own,
    accountGeneration: generation,
    storeBinding,
    storeDir: '/unused',
    binaryPath: '/unused',
    draftFileRoot: '/unused',
  };
  let sends = 0;
  let digest = '';
  const native = {
    kind: 'text',
    accountJid: own,
    nativeId: 'native-self',
    chatJid: '9988776655@lid',
    senderJid: '9988776655:1@lid',
    serverTimestamp: '2026-10-16T20:00:00Z',
    wireMessage: { conversation: 'Hello' },
  };
  const client = {
    executeOperation: async (request: { requestDigest?: string }) => {
      sends++;
      digest = request.requestDigest!;
      return {
        operationId: id,
        requestDigest: digest,
        state: 'acknowledged' as const,
        nativeId: 'native-self',
        envelope: native,
      };
    },
    operationStatus: async () => ({
      operationId: id,
      requestDigest: digest,
      state: 'acknowledged' as const,
      nativeId: 'native-self',
      envelope: native,
    }),
    status: async () => ({ authenticated: false, linkedJid: own, linkedLid: '9988776655@lid' }),
  };
  expect(
    (
      await runWhatsappSendWorker(db, { action: 'execute', operationId: id, authorizationId: auth }, context, {
        client,
      })
    ).state,
  ).toBe('uncertain');
  const originalAuthorization = db
    .prepare(
      'SELECT id,operation_id,ordinal,state,created_at,claimed_at,outcome_json FROM whatsapp_send_authorizations WHERE id=?',
    )
    .get(auth);
  const originalReceipt = db
    .prepare(
      'SELECT operation_id,receipt_json,native_envelope_json,received_at FROM whatsapp_send_receipts WHERE operation_id=?',
    )
    .get(id);
  client.status = async () => ({ authenticated: true, linkedJid: own, linkedLid: '9988776655@lid' });
  const checked = await runWhatsappSendWorker(db, { action: 'check', operationId: id }, context, {
    client,
    publish: (ownDb, operation) =>
      publishWhatsappSend(ownDb, operation.id, context, '/unused', new AbortController().signal),
  });
  expect(checked.state).toBe('sent');
  expect(sends).toBe(1);
  expect(
    db
      .prepare(
        'SELECT id,operation_id,ordinal,state,created_at,claimed_at,outcome_json FROM whatsapp_send_authorizations WHERE id=?',
      )
      .get(auth),
  ).toEqual(originalAuthorization);
  expect(
    db
      .prepare(
        'SELECT operation_id,receipt_json,native_envelope_json,received_at FROM whatsapp_send_receipts WHERE operation_id=?',
      )
      .get(id),
  ).toEqual(originalReceipt);
  expect(
    db.prepare("SELECT chat_jid FROM whatsapp_messages WHERE account_id=? AND message_id='native-self'").get(accountId),
  ).toEqual({ chat_jid: own });
});

it('does not capture an own LID from a conflicting receipt for an already uncertain text', async () => {
  const lidA = '9988776655@lid';
  const lidB = '1122334455@lid';
  const accepted = acceptWhatsappSend(db, selfSnapshot(), 3);
  const id = accepted.operations[0]!.id;
  const auth = getWhatsappOperationExecution(db, accountId, id)!.authorization!.id;
  const context = {
    accountId,
    accountJid: own,
    accountGeneration: generation,
    storeBinding,
    storeDir: '/unused',
    binaryPath: '/unused',
    draftFileRoot: '/unused',
  };
  let sends = 0;
  let digest = '';
  const native = (lid: string) => ({
    kind: 'text',
    accountJid: own,
    nativeId: 'native-self',
    chatJid: lid,
    senderJid: lid.replace('@lid', ':1@lid'),
    serverTimestamp: '2026-10-16T20:00:00Z',
    wireMessage: { conversation: 'Hello' },
  });
  const client = {
    executeOperation: async (request: { requestDigest?: string }) => {
      sends++;
      digest = request.requestDigest!;
      return {
        operationId: id,
        requestDigest: digest,
        state: 'acknowledged' as const,
        nativeId: 'native-self',
        envelope: native(lidA),
      };
    },
    operationStatus: async () => ({
      operationId: id,
      requestDigest: digest,
      state: 'acknowledged' as const,
      nativeId: 'native-self',
      envelope: native(lidB),
    }),
    status: async () => ({ authenticated: false, linkedJid: own, linkedLid: lidA }),
  };
  expect(
    (
      await runWhatsappSendWorker(db, { action: 'execute', operationId: id, authorizationId: auth }, context, {
        client,
      })
    ).state,
  ).toBe('uncertain');
  const original = db
    .prepare('SELECT receipt_json,native_envelope_json FROM whatsapp_send_receipts WHERE operation_id=?')
    .get(id);
  client.status = async () => ({ authenticated: true, linkedJid: own, linkedLid: lidB });
  await expect(runWhatsappSendWorker(db, { action: 'check', operationId: id }, context, { client })).rejects.toThrow(
    'whatsapp-send-helper-receipt-changed',
  );
  expect(whatsappStoreFor(db, accountId)?.own_lid).toBeNull();
  expect(
    db.prepare('SELECT receipt_json,native_envelope_json FROM whatsapp_send_receipts WHERE operation_id=?').get(id),
  ).toEqual(original);
  expect(getWhatsappOperation(db, accountId, id)?.state).toBe('uncertain');
  expect(sends).toBe(1);
});

it('resolves an uncertain operation as failed before dispatch without rewriting its original authorization', async () => {
  const accepted = acceptWhatsappSend(db, snapshot(), 3);
  const id = accepted.operations[0]!.id;
  const auth = getWhatsappOperationExecution(db, accountId, id)!.authorization!.id;
  const context = {
    accountId,
    accountJid: own,
    accountGeneration: generation,
    storeBinding,
    storeDir: '/unused',
    binaryPath: '/unused',
    draftFileRoot: '/unused',
  };
  let sends = 0;
  let digest = '';
  const client = {
    executeOperation: async (request: { requestDigest?: string }) => {
      sends++;
      digest = request.requestDigest!;
      throw Error('response lost before dispatch');
    },
    operationStatus: async () => ({
      operationId: id,
      requestDigest: digest,
      state: 'failed-before-dispatch' as const,
      reason: 'not-sent',
    }),
  };
  expect(
    (
      await runWhatsappSendWorker(db, { action: 'execute', operationId: id, authorizationId: auth }, context, {
        client,
      })
    ).state,
  ).toBe('uncertain');
  const originalAuthorization = db
    .prepare(
      'SELECT id,operation_id,ordinal,state,created_at,claimed_at,outcome_json FROM whatsapp_send_authorizations WHERE id=?',
    )
    .get(auth);
  const checked = await runWhatsappSendWorker(db, { action: 'check', operationId: id }, context, { client });
  expect(checked.state).toBe('failed-before-dispatch');
  expect(
    db
      .prepare(
        'SELECT id,operation_id,ordinal,state,created_at,claimed_at,outcome_json FROM whatsapp_send_authorizations WHERE id=?',
      )
      .get(auth),
  ).toEqual(originalAuthorization);
  expect(db.prepare('SELECT COUNT(*) AS n FROM whatsapp_send_authorizations WHERE operation_id=?').get(id)).toEqual({
    n: 1,
  });
  expect(sends).toBe(1);
});

it('refuses a late authenticated self LID after account generation changes', async () => {
  const accepted = acceptWhatsappSend(db, selfSnapshot(), 3);
  const id = accepted.operations[0]!.id;
  const auth = getWhatsappOperationExecution(db, accountId, id)!.authorization!.id;
  const context = {
    accountId,
    accountJid: own,
    accountGeneration: generation,
    storeBinding,
    storeDir: '/unused',
    binaryPath: '/unused',
    draftFileRoot: '/unused',
  };
  await expect(
    runWhatsappSendWorker(db, { action: 'execute', operationId: id, authorizationId: auth }, context, {
      client: {
        executeOperation: async (request) => ({
          operationId: id,
          requestDigest: request.requestDigest!,
          state: 'acknowledged' as const,
          nativeId: 'native-self',
          envelope: {
            kind: 'text',
            accountJid: own,
            nativeId: 'native-self',
            chatJid: '9988776655@lid',
            senderJid: '9988776655:1@lid',
            serverTimestamp: '2026-10-16T20:00:00Z',
            wireMessage: { conversation: 'Hello' },
          },
        }),
        operationStatus: async () => {
          throw Error('unexpected status');
        },
        status: async () => {
          setSourceEnabled(db, accountId, false);
          return { authenticated: true, linkedJid: own, linkedLid: '9988776655@lid' };
        },
      },
    }),
  ).rejects.toThrow('whatsapp-send-account-mismatch');
  expect(whatsappStoreFor(db, accountId)?.own_lid).toBeNull();
  expect(
    db
      .prepare("SELECT count(*) AS n FROM whatsapp_messages WHERE account_id=? AND message_id='native-self'")
      .get(accountId),
  ).toEqual({ n: 0 });
});

it('publishes a verified native text only once and clears its private sync marker', async () => {
  const accepted = acceptWhatsappSend(db, snapshot(), 3);
  const id = accepted.operations[0]!.id;
  const auth = getWhatsappOperationExecution(db, accountId, id)!.authorization!.id;
  const context = {
    accountId,
    accountJid: own,
    accountGeneration: generation,
    storeBinding,
    storeDir: '/unused',
    binaryPath: '/unused',
    draftFileRoot: '/unused',
  };
  const publish = (ownDb: Db, operation: { id: string }) =>
    publishWhatsappSend(ownDb, operation.id, context, '/unused', new AbortController().signal);
  const result = await runWhatsappSendWorker(
    db,
    { action: 'execute', operationId: id, authorizationId: auth },
    context,
    {
      client: {
        executeOperation: async (request) => ({
          operationId: id,
          requestDigest: request.requestDigest!,
          state: 'acknowledged' as const,
          nativeId: 'native-published',
          envelope: {
            kind: 'text',
            accountJid: own,
            nativeId: 'native-published',
            chatJid: peer,
            senderJid: own,
            serverTimestamp: '2026-10-16T20:00:00Z',
            wireMessage: { conversation: 'Hello' },
          },
        }),
        operationStatus: async () => {
          throw Error('unexpected status');
        },
      },
      publish,
    },
  );
  expect(result.state).toBe('sent');
  expect(getWhatsappOperation(db, accountId, id)?.synchronizationPending).toBe(false);
  expect(db.prepare("SELECT count(*) AS n FROM whatsapp_messages WHERE message_id='native-published'").get()).toEqual({
    n: 1,
  });
  await runWhatsappSendWorker(db, { action: 'check', operationId: id }, context, {
    client: {
      executeOperation: async () => {
        throw Error('second send');
      },
      operationStatus: async () => {
        throw Error('second status');
      },
    },
    publish,
  });
  expect(db.prepare("SELECT count(*) AS n FROM whatsapp_messages WHERE message_id='native-published'").get()).toEqual({
    n: 1,
  });
});

// Value: protects=an acknowledged WhatsApp reply clears its chat by the normal rule, with no Done mark (spec "The user
// can mark a conversation done", D7); fails_when=the published Sent record does not count as the user's turn, or the
// send writes a mark; seam=publishWhatsappSend + listInboxSource.
it('an acknowledged send moves the chat to Caught up through its held Sent record, with no Done mark', async () => {
  setDefaultLevels(db, { unknown: 'usual' }, 0);
  const incoming = mapWhatsappMessage(
    {
      rowid: 1,
      chat_jid: peer,
      chat_kind: 'dm',
      chat_name: null,
      msg_id: 'native-incoming',
      sender_jid: peer,
      sender_name: null,
      ts: Math.floor(Date.parse('2026-10-16T19:00:00Z') / 1_000),
      from_me: 0,
      text: 'Are you coming?',
      quoted_msg_id: null,
      is_forwarded: 0,
      reaction_to_id: null,
      reaction_emoji: null,
      media_type: null,
      media_caption: null,
      filename: null,
      mime_type: null,
      downloadable: 0,
      file_length: null,
      media_unavailable_at: null,
      revoked: 0,
      deleted_for_me: 0,
      deleted_at: null,
      deletion_reason: null,
      payload_purged_at: null,
      edited: 0,
      edited_ts: 0,
      is_poll: 0,
    },
    { region: 'US', ownJid: own, ownLid: null, chatName: null, members: [], name: () => null, reactions: [] },
  )!;
  const sourceOperation = beginSourceOperation(db, accountId, 'incoming');
  new SourceIngestion(db, { whatsapp: whatsappRepository }, { limits: { records: 1, bytes: 1 << 20 } }).accept(
    {
      contractVersion: 1,
      source: 'whatsapp',
      accountId,
      streamId: 'incoming',
      ingestionOperationId: sourceOperation.ingestion_operation_id!,
      generation,
      batchId: 'incoming-batch',
      sequence: 0,
      checkpoint: null,
      type: 'batch',
      terminal: true,
      mutations: [{ type: 'upsert', payload: incoming }],
    },
    'available',
  );
  const section = (bucket: 'attention' | 'caught-up') =>
    listInboxSource(db, { source: 'whatsapp', accountId, mode: 'prioritized', bucket, limit: 50 }).rows.map(
      (row) => row.id,
    );
  const [waiting] = section('attention');
  expect(waiting).toBeDefined();
  const accepted = acceptWhatsappSend(db, snapshot(), 3);
  const id = accepted.operations[0]!.id;
  const auth = getWhatsappOperationExecution(db, accountId, id)!.authorization!.id;
  const context = {
    accountId,
    accountJid: own,
    accountGeneration: generation,
    storeBinding,
    storeDir: '/unused',
    binaryPath: '/unused',
    draftFileRoot: '/unused',
  };
  const result = await runWhatsappSendWorker(
    db,
    { action: 'execute', operationId: id, authorizationId: auth },
    context,
    {
      client: {
        executeOperation: async (request) => ({
          operationId: id,
          requestDigest: request.requestDigest!,
          state: 'acknowledged' as const,
          nativeId: 'native-reply',
          envelope: {
            kind: 'text',
            accountJid: own,
            nativeId: 'native-reply',
            chatJid: peer,
            senderJid: own,
            serverTimestamp: '2026-10-16T20:00:00Z',
            wireMessage: { conversation: 'Hello' },
          },
        }),
        operationStatus: async () => {
          throw Error('unexpected status');
        },
      },
      publish: (ownDb, operation) =>
        publishWhatsappSend(ownDb, operation.id, context, '/unused', new AbortController().signal),
    },
  );
  expect(result.state).toBe('sent');
  expect(section('attention')).toEqual([]);
  expect(section('caught-up')).toContain(waiting);
  expect(db.prepare('SELECT count(*) FROM inbox_conversation_done').pluck().get()).toBe(0);
});

it('keeps Sent pending after local publication failure and preserves later source edits and tombstones', async () => {
  const accepted = acceptWhatsappSend(db, snapshot(), 3);
  const id = accepted.operations[0]!.id;
  const auth = getWhatsappOperationExecution(db, accountId, id)!.authorization!.id;
  const context = {
    accountId,
    accountJid: own,
    accountGeneration: generation,
    storeBinding,
    storeDir: '/unused',
    binaryPath: '/unused',
    draftFileRoot: '/unused',
  };
  const client = {
    executeOperation: async (request: { requestDigest?: string }) => ({
      operationId: id,
      requestDigest: request.requestDigest!,
      state: 'acknowledged' as const,
      nativeId: 'native-later',
      envelope: {
        kind: 'text',
        accountJid: own,
        nativeId: 'native-later',
        chatJid: peer,
        senderJid: own,
        serverTimestamp: '2026-10-16T20:00:00Z',
        wireMessage: { conversation: 'Hello' },
      },
    }),
    operationStatus: async () => {
      throw Error('status must not resend');
    },
  };
  expect(
    (
      await runWhatsappSendWorker(db, { action: 'execute', operationId: id, authorizationId: auth }, context, {
        client,
        publish: async () => {
          throw Error('local failure');
        },
      })
    ).state,
  ).toBe('sent');
  expect(getWhatsappOperation(db, accountId, id)?.synchronizationPending).toBe(true);
  const publish = (ownDb: Db, operation: { id: string }) =>
    publishWhatsappSend(ownDb, operation.id, context, '/unused', new AbortController().signal);
  await runWhatsappSendWorker(db, { action: 'check', operationId: id }, context, {
    client: {
      executeOperation: async () => {
        throw Error('second send');
      },
      operationStatus: async () => {
        throw Error('second status');
      },
    },
    publish,
  });
  expect(getWhatsappOperation(db, accountId, id)?.synchronizationPending).toBe(false);
  expect(db.prepare("SELECT count(*) AS n FROM whatsapp_messages WHERE message_id='native-later'").get()).toEqual({
    n: 1,
  });
  for (const [revision, state] of [
    [2, 'live'],
    [3, 'deleted'],
  ] as const) {
    db.prepare('UPDATE source_records SET revision=?,state=? WHERE account_id=?').run(revision, state, accountId);
    db.prepare('UPDATE whatsapp_send_operations SET synchronization_pending=1 WHERE id=?').run(id);
    await publish(db, { id });
    expect(db.prepare('SELECT revision,state FROM source_records WHERE account_id=?').get(accountId)).toEqual({
      revision,
      state,
    });
    expect(db.prepare("SELECT count(*) AS n FROM whatsapp_messages WHERE message_id='native-later'").get()).toEqual({
      n: 1,
    });
  }
});

it('advances preparation revision and update time using the injected clock', () => {
  expect(
    (db.prepare("SELECT updated_at FROM chat_drafts WHERE id='draft'").get() as { updated_at: number }).updated_at,
  ).toBe(2);
  const next = saveWhatsappPreparation(
    db,
    'draft',
    2,
    {
      version: 1,
      recipientProofs: [],
      conversationJid: peer,
      group: null,
      quote: null,
      mentions: [],
    },
    9,
  );
  expect(next.revision).toBe(3);
  expect(next.updatedAt).toBe(9);
});

it('rejects a fabricated held recipient witness before storing preparation', () => {
  db.prepare(
    "INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,created_at,updated_at) VALUES('forged',?,'whatsapp',NULL,NULL,'',1,1,1)",
  ).run(accountId);
  const proof = heldProof(peer, 2);
  expect(() =>
    saveWhatsappPreparation(
      db,
      'forged',
      1,
      {
        version: 1,
        recipientProofs: [{ ...proof, localWitness: { ...proof.localWitness, id: 'fabricated-chat' } }],
        conversationJid: null,
        group: { name: 'Family', members: [peer] },
        quote: null,
        mentions: [],
      },
      2,
    ),
  ).toThrow('chat-recipient-unavailable');
});

it('deduplicates one saved revision and keeps its accepted operation after draft discard', () => {
  const first = acceptWhatsappSend(db, snapshot(), 2);
  expect(first.operations).toHaveLength(1);
  expect(acceptWhatsappSend(db, snapshot(), 3).id).toBe(first.id);
  db.prepare('DELETE FROM chat_drafts WHERE id=?').run('draft');
  expect(listWhatsappBatches(db, { accountId, limit: 10 }).rows[0]?.id).toBe(first.id);
  const reader = chatReads.listWhatsappBatches(db, { accountId, limit: 1 });
  expect(reader.rows[0]?.id).toBe(first.id);
  expect(JSON.stringify(reader)).not.toMatch(/snapshot_json|part_json|authorization|storeBinding|accountJid/);
});

it('binds a claim to its one durable authorization and leaves acknowledged parts immutable', () => {
  const first = acceptWhatsappSend(db, snapshot(), 2);
  const operation = first.operations[0]!;
  const auth = db.prepare('SELECT id FROM whatsapp_send_authorizations WHERE operation_id=?').get(operation.id) as {
    id: string;
  };
  expect(claimWhatsappOperation(db, operation.id, auth.id, 3).operationId).toBe(operation.id);
  expect(() => claimWhatsappOperation(db, operation.id, auth.id, 4)).toThrow();
  expect(
    settleWhatsappOperation(
      db,
      operation.id,
      { state: 'sent', operationId: operation.id, nativeMessageId: 'native-1', synchronizationPending: true },
      5,
    ).state,
  ).toBe('sent');
  expect(() =>
    settleWhatsappOperation(db, operation.id, { state: 'uncertain', operationId: operation.id, code: 'lost' }, 6),
  ).toThrow();
});

it('refuses a prepared claim after the account generation changes', () => {
  const first = acceptWhatsappSend(db, snapshot(), 2);
  const operation = first.operations[0]!;
  const auth = db.prepare('SELECT id FROM whatsapp_send_authorizations WHERE operation_id=?').get(operation.id) as {
    id: string;
  };
  setSourceEnabled(db, accountId, false);
  expect(() => claimWhatsappOperation(db, operation.id, auth.id, 3)).toThrow('whatsapp-send-account-changed');
});

it('does not claim a later part while an earlier one remains unacknowledged', () => {
  const first = acceptWhatsappSend(db, snapshot(), 2);
  const original = first.operations[0]!;
  db.prepare(
    `INSERT INTO whatsapp_send_operations
    (id,batch_id,part_index,kind,request_digest,part_json,state,created_at,updated_at)
    SELECT 'second',batch_id,1,kind,request_digest,part_json,'prepared',2,2
    FROM whatsapp_send_operations WHERE id=?`,
  ).run(original.id);
  db.prepare(
    "INSERT INTO whatsapp_send_authorizations(id,operation_id,ordinal,state,created_at) VALUES('second-auth','second',1,'prepared',2)",
  ).run();
  expect(() => claimWhatsappOperation(db, 'second', 'second-auth', 3)).toThrow('whatsapp-send-preceding-unresolved');
});

it('rejects a saved preparation or snapshot aimed away from the draft conversation', () => {
  expect(() =>
    saveWhatsappPreparation(
      db,
      'draft',
      2,
      {
        version: 1,
        recipientProofs: [],
        conversationJid: '14155552672@s.whatsapp.net',
        group: null,
        quote: null,
        mentions: [],
      },
      3,
    ),
  ).toThrow('whatsapp-send-target-changed');
  expect(() => acceptWhatsappSend(db, { ...snapshot(), targetJid: '14155552672@s.whatsapp.net' }, 2)).toThrow(
    'whatsapp-send-target-changed',
  );
});

it('requires a reviewed recipient proof when a pending direct draft has no persisted conversation', () => {
  db.prepare(
    "INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,created_at,updated_at) VALUES('pending',?,'whatsapp',NULL,NULL,'Hello',1,1,1)",
  ).run(accountId);
  expect(() =>
    saveWhatsappPreparation(
      db,
      'pending',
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
    ),
  ).toThrow('whatsapp-send-target-changed');
  saveWhatsappPreparation(
    db,
    'pending',
    1,
    {
      version: 1,
      recipientProofs: [],
      conversationJid: null,
      group: null,
      quote: null,
      mentions: [],
    },
    2,
  );
  expect(() => acceptWhatsappSend(db, { ...snapshot(), draftId: 'pending', targetJid: peer }, 2)).toThrow(
    'whatsapp-send-target-changed',
  );
  const other = '14155552672@s.whatsapp.net';
  saveWhatsappPreparation(
    db,
    'pending',
    2,
    {
      version: 1,
      recipientProofs: [peer, other].map((verifiedJid) => heldProof(verifiedJid, 3)),
      conversationJid: peer,
      group: null,
      quote: null,
      mentions: [],
    },
    3,
  );
  expect(() => acceptWhatsappSend(db, { ...snapshot(), draftId: 'pending', revision: 3, targetJid: other }, 3)).toThrow(
    'whatsapp-send-target-changed',
  );
});

it('freezes group creation separately from sending and keeps account-scoped cursor pages bounded', () => {
  db.prepare(
    "INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,created_at,updated_at) VALUES('group-draft',?,'whatsapp',NULL,NULL,'',1,1,1)",
  ).run(accountId);
  const group: WhatsappCreateGroupSnapshot = {
    kind: 'create-group',
    draftId: 'group-draft',
    revision: 2,
    accountId,
    accountJid: own,
    accountGeneration: generation,
    storeBinding,
    name: 'Family',
    members: [peer],
  };
  saveWhatsappPreparation(
    db,
    'group-draft',
    1,
    {
      version: 1,
      recipientProofs: [heldProof(peer, 2)],
      conversationJid: null,
      group: { name: 'Family', members: [peer] },
      quote: null,
      mentions: [],
    },
    2,
  );
  const first = acceptWhatsappSend(db, group, 2);
  expect(first.operations.map((o) => o.kind)).toEqual(['create-group']);
  expect(first.targetJid).toBeNull();
  expect(validateWhatsappSendResult({ state: 'accepted', batch: first }).state).toBe('accepted');
  expect(acceptWhatsappSend(db, group, 3).id).toBe(first.id);
  const operation = first.operations[0]!;
  const auth = db.prepare('SELECT id FROM whatsapp_send_authorizations WHERE operation_id=?').get(operation.id) as {
    id: string;
  };
  claimWhatsappOperation(db, operation.id, auth.id, 4);
  for (const members of [
    [],
    [
      { jid: peer, state: 'added' as const, code: null },
      { jid: peer, state: 'failed' as const, code: 'duplicate' },
    ],
  ])
    expect(() =>
      settleWhatsappOperation(
        db,
        operation.id,
        {
          state: 'sent',
          operationId: operation.id,
          nativeMessageId: 'group-1@g.us',
          synchronizationPending: false,
          groupResult: { groupJid: 'group-1@g.us', members },
        },
        5,
      ),
    ).toThrow('whatsapp-send-receipt-mismatch');
  expect(() =>
    settleWhatsappOperation(
      db,
      operation.id,
      {
        state: 'sent',
        operationId: operation.id,
        nativeMessageId: 'group-1@g.us',
        synchronizationPending: false,
        groupResult: {
          groupJid: 'group-1@g.us',
          members: [{ jid: 'unapproved@s.whatsapp.net', state: 'added', code: null }],
        },
      },
      5,
    ),
  ).toThrow('whatsapp-send-receipt-mismatch');
  const settled = settleWhatsappOperation(
    db,
    operation.id,
    {
      state: 'sent',
      operationId: operation.id,
      nativeMessageId: 'group-1@g.us',
      synchronizationPending: false,
      groupResult: { groupJid: 'group-1@g.us', members: [{ jid: peer, state: 'failed', code: 'restricted' }] },
    },
    5,
  );
  expect(settled.groupResult?.members).toEqual([{ jid: peer, state: 'failed', code: 'restricted' }]);
  expect(listWhatsappBatches(db, { accountId, limit: 100 }).rows).toHaveLength(1);
  expect(listWhatsappBatches(db, { accountId: 'other', limit: 10 }).rows).toEqual([]);
});

it('scopes private batch and operation lookups to the owning account', () => {
  const first = acceptWhatsappSend(db, snapshot(), 2);
  expect(getWhatsappBatch(db, 'other', first.id)).toBeNull();
  expect(getWhatsappOperation(db, 'other', first.operations[0]!.id)).toBeNull();
  expect(chatReads.getWhatsappBatch(db, 'other', first.id)).toBeNull();
  expect(chatReads.getWhatsappOperation(db, 'other', first.operations[0]!.id)).toBeNull();
  expect(getWhatsappBatch(db, accountId, first.id)?.id).toBe(first.id);
  expect(getWhatsappOperation(db, accountId, first.operations[0]!.id)?.id).toBe(first.operations[0]!.id);
});

it('caps private batch pages at fifty and rejects a cursor from another account scope', () => {
  const add = db.prepare(`INSERT INTO whatsapp_send_batches
    (id,account_id,draft_id,draft_revision,action,account_jid,account_generation,store_binding,target_jid,snapshot_json,created_at)
    VALUES(?,?,?,1,'send',?,?,?,?,'{}',?)`);
  for (let i = 0; i < 53; i += 1)
    add.run(`batch-${i}`, accountId, `draft-${i}`, own, generation, storeBinding, peer, i);
  const first = listWhatsappBatches(db, { accountId, limit: 500 });
  expect(first.rows).toHaveLength(50);
  expect(first.nextCursor).toBeTruthy();
  expect(listWhatsappBatches(db, { accountId, cursor: first.nextCursor!, limit: 500 }).rows).toHaveLength(3);
  expect(() => listWhatsappBatches(db, { accountId: 'other', cursor: first.nextCursor! })).toThrow();
});

it.each(['witness-gone', 'proof-stale'] as const)(
  'invalid member at Create refuses before any request (%s)',
  (condition) => {
    // complete-uat-ws08 W02-c: a reviewed member that is no longer valid when the user chooses Create group stops
    // creation before any batch, operation or authorization exists, so no helper request can follow.
    const other = '14155552672@s.whatsapp.net';
    db.prepare(
      "INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,created_at,updated_at) VALUES('invalid-member',?,'whatsapp',NULL,NULL,'',1,1,1)",
    ).run(accountId);
    const otherProof = heldProof(other, 2);
    saveWhatsappPreparation(
      db,
      'invalid-member',
      1,
      {
        version: 1,
        recipientProofs: [heldProof(peer, 2), otherProof],
        conversationJid: null,
        group: { name: 'Family', members: [peer, other] },
        quote: null,
        mentions: [],
      },
      2,
    );
    const binding = { accountId, accountGeneration: generation, storeBinding };
    // Reviewed and valid first: the same Create would pass.
    expect(() => validateWhatsappGroupDraftProofs(db, 'invalid-member', 2, binding)).not.toThrow();
    if (condition === 'witness-gone')
      db.prepare('DELETE FROM whatsapp_chat_members WHERE account_id=? AND chat_jid=?').run(accountId, other);
    else db.prepare('UPDATE source_connections SET generation=generation+1 WHERE account_id=?').run(accountId);
    const live = condition === 'witness-gone' ? binding : { ...binding, accountGeneration: generation + 1 };
    const group: WhatsappCreateGroupSnapshot = {
      kind: 'create-group',
      draftId: 'invalid-member',
      revision: 2,
      accountId,
      accountJid: own,
      accountGeneration: live.accountGeneration,
      storeBinding,
      name: 'Family',
      members: [peer, other],
    };
    // The order main's Create group uses inside its one write (src/main/ipc/whatsappSend.ts `perform`).
    const create = (): void => {
      db.transaction(() => {
        validateWhatsappGroupDraftProofs(db, 'invalid-member', 2, live);
        acceptWhatsappSend(db, group, 3);
      }).immediate();
    };
    expect(create).toThrow(condition === 'witness-gone' ? 'chat-recipient-unavailable' : 'whatsapp-recipient-stale');
    expect(db.prepare("SELECT COUNT(*) n FROM whatsapp_send_batches WHERE draft_id='invalid-member'").get()).toEqual({
      n: 0,
    });
    expect(db.prepare('SELECT COUNT(*) n FROM whatsapp_send_operations').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) n FROM whatsapp_send_authorizations').get()).toEqual({ n: 0 });
    // The preparation stays for review with its reviewed title and members.
    expect(
      db.prepare("SELECT revision FROM chat_drafts WHERE id='invalid-member'").get() as { revision: number },
    ).toEqual({ revision: 2 });
    // Even without main's proof check the journal refuses: a member set the preparation does not hold
    // (witness-gone: whatsapp-send-group-changed), or, first, a stale account generation (proof-stale:
    // whatsapp-send-account-changed, the binding fence, not a member-set check).
    expect(() => acceptWhatsappSend(db, { ...group, accountGeneration: generation, members: [peer] }, 3)).toThrow(
      condition === 'witness-gone' ? 'whatsapp-send-group-changed' : 'whatsapp-send-account-changed',
    );
    expect(db.prepare('SELECT COUNT(*) n FROM whatsapp_send_batches').get()).toEqual({ n: 0 });
  },
);

const draftRow = (id = 'draft') =>
  db.prepare('SELECT revision,body FROM chat_drafts WHERE id=?').get(id) as
    { revision: number; body: string } | undefined;
const authFor = (operationId: string): string =>
  (
    db
      .prepare('SELECT id FROM whatsapp_send_authorizations WHERE operation_id=? ORDER BY ordinal DESC')
      .get(operationId) as { id: string }
  ).id;
const settleSent = (operationId: string, nativeId: string, at: number) => {
  claimWhatsappOperation(db, operationId, authFor(operationId), at);
  return settleWhatsappOperation(
    db,
    operationId,
    { state: 'sent', operationId, nativeMessageId: nativeId, synchronizationPending: true },
    at + 1,
  );
};
const addSecondPart = (firstOperationId: string): string => {
  db.prepare(
    `INSERT INTO whatsapp_send_operations
    (id,batch_id,part_index,kind,request_digest,part_json,state,created_at,updated_at)
    SELECT 'second',batch_id,1,kind,request_digest,part_json,'prepared',2,2
    FROM whatsapp_send_operations WHERE id=?`,
  ).run(firstOperationId);
  db.prepare(
    "INSERT INTO whatsapp_send_authorizations(id,operation_id,ordinal,state,created_at) VALUES('second-auth','second',1,'prepared',2)",
  ).run();
  return 'second';
};

// Value: protects=a WhatsApp send whose every part has the server acknowledgement completes its draft (spec "A sent
// WhatsApp draft is completed"); fails_when=Sent leaves the draft, or the draft goes before the last part is Sent;
// why_new=no WhatsApp path deleted a sent draft (real-profile defect 2026-12-04); seam=settleWhatsappOperation.
it('completes the sent draft only when every part of its send is Sent', () => {
  const batch = acceptWhatsappSend(db, snapshot(), 2);
  const second = addSecondPart(batch.operations[0]!.id);
  settleSent(batch.operations[0]!.id, 'native-1', 3);
  expect(draftRow()).toEqual({ revision: 2, body: 'Hello' });
  settleSent(second, 'native-2', 5);
  expect(draftRow()).toBeUndefined();
  // The Sent status stays readable for the released draft.
  const kept = listWhatsappBatches(db, { accountId, draftId: 'draft', limit: 10 }).rows;
  expect(kept.map((row) => row.operations.map((part) => part.state))).toEqual([['sent', 'sent']]);
});

// Value: protects=a send with an unproven part keeps its draft until an exact Check proves Sent; fails_when=an
// uncertain part releases the draft, or the exact resolution to Sent does not complete it; why_new=completion is new;
// seam=settleWhatsappOperation.
it('keeps the draft while any part is uncertain and completes it when Check proves the part Sent', () => {
  const batch = acceptWhatsappSend(db, snapshot(), 2);
  const second = addSecondPart(batch.operations[0]!.id);
  settleSent(batch.operations[0]!.id, 'native-1', 3);
  claimWhatsappOperation(db, second, 'second-auth', 5);
  settleWhatsappOperation(db, second, { state: 'uncertain', operationId: second, code: 'lost' }, 6);
  expect(draftRow()).toEqual({ revision: 2, body: 'Hello' });
  settleWhatsappOperation(
    db,
    second,
    { state: 'sent', operationId: second, nativeMessageId: 'native-2', synchronizationPending: true },
    7,
  );
  expect(draftRow()).toBeUndefined();
});

// Value: protects=text the user saved after Send survives the send's completion; fails_when=completion deletes a draft
// whose revision is newer than the one the batch sent; why_new=completion is new; seam=settleWhatsappOperation.
it('keeps a draft the user edited after the send', () => {
  const batch = acceptWhatsappSend(db, snapshot(), 2);
  db.prepare("UPDATE chat_drafts SET body='Hello again',revision=3 WHERE id='draft'").run();
  settleSent(batch.operations[0]!.id, 'native-1', 3);
  expect(draftRow()).toEqual({ revision: 3, body: 'Hello again' });
});

// Value: protects=a created group keeps the draft whose message the user sends next; fails_when=a Sent create-group
// batch completes its draft; why_new=completion is new; seam=settleWhatsappOperation.
it('keeps the draft when only a group creation is Sent', () => {
  db.prepare(
    "INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,created_at,updated_at) VALUES('group-draft',?,'whatsapp',NULL,NULL,'Hi all',1,1,1)",
  ).run(accountId);
  saveWhatsappPreparation(
    db,
    'group-draft',
    1,
    {
      version: 1,
      recipientProofs: [heldProof(peer, 2)],
      conversationJid: null,
      group: { name: 'Family', members: [peer] },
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
      members: [peer],
    },
    2,
  );
  const operation = batch.operations[0]!.id;
  claimWhatsappOperation(db, operation, authFor(operation), 3);
  settleWhatsappOperation(
    db,
    operation,
    {
      state: 'sent',
      operationId: operation,
      nativeMessageId: 'group-1@g.us',
      synchronizationPending: false,
      groupResult: { groupJid: 'group-1@g.us', members: [{ jid: peer, state: 'added', code: null }] },
    },
    4,
  );
  expect(draftRow('group-draft')?.revision).toBe(2);
});

// Value: protects=a Sent retry completes the draft of the send it continues; fails_when=the successor's synthetic draft
// id is used, so the origin draft stays; why_new=completion is new; seam=retryWhatsappOperation + settle.
it('completes the origin draft when a retried part is Sent', () => {
  const batch = acceptWhatsappSend(db, snapshot(), 2);
  const original = batch.operations[0]!.id;
  claimWhatsappOperation(db, original, authFor(original), 3);
  settleWhatsappOperation(db, original, { state: 'failed-before-dispatch', operationId: original, code: 'offline' }, 4);
  expect(draftRow()?.revision).toBe(2);
  const retry = retryWhatsappOperation(
    db,
    { accountId, operationId: original, requestId: 'retry-1', duplicateRiskApproved: false },
    5,
  );
  settleSent(retry.operations[0]!.id, 'native-1', 6);
  expect(draftRow()).toBeUndefined();
});

// Value: protects=the worker completes the draft in the Sent transaction and a replayed Check after a restart is a
// no-op that leaves the user's next draft alone; fails_when=completion runs outside the worker's Sent path, or a
// replay deletes or throws; why_new=completion is new; seam=runWhatsappSendWorker execute + check.
it('completes the draft from the worker and replays a Check without touching the next draft', async () => {
  const accepted = acceptWhatsappSend(db, snapshot(), 3);
  const id = accepted.operations[0]!.id;
  let sends = 0;
  const acknowledged = (request: { operationId: string; requestDigest?: string }) => ({
    operationId: request.operationId,
    requestDigest: request.requestDigest!,
    state: 'acknowledged' as const,
    nativeId: 'native-1',
    envelope: {
      kind: 'text',
      accountJid: own,
      nativeId: 'native-1',
      chatJid: peer,
      senderJid: own,
      serverTimestamp: '2026-10-16T20:00:00Z',
      wireMessage: {},
    },
  });
  let digest = '';
  const client = {
    executeOperation: async (request: { operationId: string; requestDigest?: string }) => {
      sends++;
      digest = request.requestDigest!;
      return acknowledged(request);
    },
    operationStatus: async () => acknowledged({ operationId: id, requestDigest: digest }),
  };
  const context = {
    accountId,
    accountJid: own,
    accountGeneration: generation,
    storeBinding,
    storeDir: '/unused',
    binaryPath: '/unused',
    draftFileRoot: '/unused',
  };
  const result = await runWhatsappSendWorker(
    db,
    { action: 'execute', operationId: id, authorizationId: authFor(id) },
    context,
    { client },
  );
  expect(result.state).toBe('sent');
  expect(draftRow()).toBeUndefined();
  db.prepare(
    "INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,created_at,updated_at) VALUES('next-draft',?,'whatsapp',?,NULL,'Next',1,9,9)",
  ).run(accountId, peer);
  await runWhatsappSendWorker(db, { action: 'check', operationId: id }, context, { client });
  expect(sends).toBe(1);
  expect(draftRow('next-draft')).toEqual({ revision: 1, body: 'Next' });
  expect(getWhatsappOperation(db, accountId, id)?.state).toBe('sent');
});
