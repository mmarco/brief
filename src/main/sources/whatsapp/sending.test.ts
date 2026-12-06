import { afterEach, expect, it, vi } from 'vitest';
import { open, type Db } from '../../../db/index';
import { activateWhatsapp, createPairingStore } from '../../../db/whatsapp/whatsappAccounts';
import { listWhatsappRecoveryPage, whatsappRecoveryHighWater } from '../../../db/whatsapp/whatsappSendExecution';
import { createWhatsappSending } from './sending';
import { removeChatAccountState } from '../../../db/chat/chatRetention';
import { recoverWhatsappLaunch } from '../../workers/whatsappSendWorker';

let db: Db | undefined;
afterEach(() => db?.close());

function heldOperations(count: number) {
  db = open(':memory:');
  const store = createPairingStore(db, 1);
  const account = activateWhatsapp(db, {
    e164: '+14155552699',
    storeId: store.store_id,
    ownJid: '14155552699@s.whatsapp.net',
    lowerBound: 0,
    now: 1,
  });
  const insertBatch = db.prepare(`INSERT INTO whatsapp_send_batches
    (id,account_id,draft_id,draft_revision,action,account_jid,account_generation,store_binding,
     target_jid,snapshot_json,created_at,recipient_proofs_json,recipient_target_kind)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insertOperation = db.prepare(`INSERT INTO whatsapp_send_operations
    (id,batch_id,part_index,kind,request_digest,part_json,state,created_at,updated_at)
    VALUES(?,?,0,'text','digest','{}','uncertain',?,?)`);
  db.transaction(() => {
    for (let i = 0; i < count; i++) {
      insertBatch.run(
        `batch-${i}`,
        account.id,
        `draft-${i}`,
        1,
        'send',
        '14155552699@s.whatsapp.net',
        account.generation,
        store.store_epoch,
        '14155552671@s.whatsapp.net',
        '{}',
        10 + i,
        '[]',
        'existing-conversation',
      );
      insertOperation.run(`operation-${i}`, `batch-${i}`, 10 + i, 10 + i);
    }
  }).immediate();
  return {
    db,
    accountId: account.id,
    context: {
      accountId: account.id,
      accountJid: '14155552699@s.whatsapp.net',
      accountGeneration: account.generation,
      storeBinding: store.store_epoch,
      storeDir: '/owned/store',
      binaryPath: '/owned/helper',
      draftFileRoot: '/owned/files',
    },
  };
}

it('pages all launch-held work once and caps automatic checks at four', async () => {
  const held = heldOperations(51);
  const highWater = whatsappRecoveryHighWater(held.db, held.accountId);
  const first = listWhatsappRecoveryPage(held.db, held.accountId, { cutoff: 100, highWater, limit: 50 });
  expect(first).toHaveLength(50);
  const second = listWhatsappRecoveryPage(held.db, held.accountId, {
    cutoff: 100,
    highWater,
    limit: 50,
    after: first.at(-1)!,
  });
  expect(second.map((row) => row.id)).toEqual(['operation-50']);
  held.db.prepare("UPDATE whatsapp_send_operations SET updated_at=1000 WHERE id='operation-0'").run();
  expect(
    listWhatsappRecoveryPage(held.db, held.accountId, {
      cutoff: 100,
      highWater,
      limit: 50,
      after: first.at(-1)!,
    }).map((row) => row.id),
  ).toEqual(['operation-50']);
  held.db
    .prepare(
      `INSERT INTO whatsapp_send_batches
    (id,account_id,draft_id,draft_revision,action,account_jid,account_generation,store_binding,
     target_jid,snapshot_json,created_at,recipient_proofs_json,recipient_target_kind)
    SELECT 'new-batch',account_id,'new-draft',draft_revision,action,account_jid,account_generation,
      store_binding,target_jid,snapshot_json,20,recipient_proofs_json,recipient_target_kind
    FROM whatsapp_send_batches WHERE id='batch-0'`,
    )
    .run();
  held.db
    .prepare(
      `INSERT INTO whatsapp_send_operations
    (id,batch_id,part_index,kind,request_digest,part_json,state,created_at,updated_at)
    VALUES('new-operation','new-batch',0,'text','digest','{}','uncertain',20,20)`,
    )
    .run();
  const checked: string[] = [];
  const mirror = vi.fn(async () => undefined);
  const recovered = await recoverWhatsappLaunch(
    held.db,
    held.context,
    {
      cutoff: 100,
      highWater,
      batchLimit: 50,
      networkChecksPerAccount: 4,
    },
    {
      mirror,
      check: async (id) => {
        checked.push(id);
      },
    },
  );
  expect(recovered).toEqual({ pages: 2, checks: 4 });
  expect(checked).toHaveLength(4);
  expect(checked).not.toContain('new-operation');
  const sending = createWhatsappSending({
    db: () => held.db,
    accounts: () => [held.accountId],
    activeContext: () => ({ accountId: held.accountId, storeDir: '/owned/store' }) as never,
    preservationContext: () => null,
    mirror,
    recoverAccount: async () => undefined,
    retire: async () => undefined,
  });
  await sending.recoverWhatsappSending({ cutoff: 100, batchLimit: 50, networkChecksPerAccount: 4 });
  expect(mirror).toHaveBeenCalledOnce();
  expect(checked).toHaveLength(4);
  expect(checked).not.toContain('new-operation');
});

it('uses the helper status route for 51 launch-held operations without dispatching a send or creation', async () => {
  const held = heldOperations(51);
  held.db
    .transaction(() => {
      const auth = held.db.prepare(`INSERT INTO whatsapp_send_authorizations
      (id,operation_id,ordinal,state,created_at) VALUES(?,?,1,'claimed',?)`);
      const wire = held.db.prepare(`INSERT INTO whatsapp_send_wire_requests
      (operation_id,authorization_id,request_digest,request_json,recorded_at) VALUES(?,?,'digest','{}',?)`);
      for (let i = 0; i < 51; i++) {
        const id = `operation-${i}`;
        const authorizationId = `auth-${i}`;
        auth.run(authorizationId, id, 10 + i);
        wire.run(id, authorizationId, 10 + i);
      }
    })
    .immediate();
  const status = vi.fn(async (lookup: { operationId: string }) => ({
    operationId: lookup.operationId,
    requestDigest: 'digest',
    state: 'uncertain' as const,
  }));
  const execute = vi.fn(async () => {
    throw new Error('startup-must-not-execute');
  });
  const verifyRecipients = vi.fn(async () => {
    throw new Error('startup-must-not-create');
  });
  const result = await recoverWhatsappLaunch(
    held.db,
    held.context,
    {
      cutoff: 100,
      highWater: whatsappRecoveryHighWater(held.db, held.accountId),
      batchLimit: 50,
      networkChecksPerAccount: 4,
    },
    {
      mirror: async () => undefined,
      client: { operationStatus: status, executeOperation: execute, verifyRecipients },
    },
  );
  expect(result).toEqual({ pages: 2, checks: 4 });
  expect(status).toHaveBeenCalledTimes(4);
  expect(status.mock.calls.map(([lookup]) => lookup.operationId)).toEqual([
    'operation-0',
    'operation-1',
    'operation-2',
    'operation-3',
  ]);
  expect(execute).not.toHaveBeenCalled();
  expect(verifyRecipients).not.toHaveBeenCalled();
});

it('starts another account recovery while the first account remains blocked', async () => {
  const held = heldOperations(0);
  const otherStore = createPairingStore(held.db, 2);
  const other = activateWhatsapp(held.db, {
    e164: '+14155552700',
    storeId: otherStore.store_id,
    ownJid: '14155552700@s.whatsapp.net',
    lowerBound: 0,
    now: 2,
  });
  let releaseFirst!: () => void;
  const first = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const started: string[] = [];
  const sending = createWhatsappSending({
    db: () => held.db,
    accounts: () => [held.accountId, other.id],
    activeContext: (id) => ({ ...held.context, accountId: id }),
    preservationContext: () => null,
    mirror: async () => undefined,
    recoverAccount: async (context) => {
      started.push(context.accountId);
      if (context.accountId === held.accountId) await first;
    },
    retire: async () => undefined,
  });
  const recovery = sending.recoverWhatsappSending({ cutoff: 100, batchLimit: 50, networkChecksPerAccount: 4 });
  await new Promise((resolve) => setImmediate(resolve));
  expect(started).toEqual([held.accountId, other.id]);
  releaseFirst();
  await recovery;
});

it('reports a fixed failure count while another account still completes recovery', async () => {
  const held = heldOperations(0);
  const otherStore = createPairingStore(held.db, 2);
  const other = activateWhatsapp(held.db, {
    e164: '+14155552700',
    storeId: otherStore.store_id,
    ownJid: '14155552700@s.whatsapp.net',
    lowerBound: 0,
    now: 2,
  });
  const completed: string[] = [];
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    const sending = createWhatsappSending({
      db: () => held.db,
      accounts: () => [held.accountId, other.id],
      activeContext: (id) => ({ ...held.context, accountId: id }),
      preservationContext: () => null,
      mirror: async () => undefined,
      recoverAccount: async (context) => {
        if (context.accountId === held.accountId) throw new Error(`private-${held.accountId}`);
        completed.push(context.accountId);
      },
      retire: async () => undefined,
    });
    await sending.recoverWhatsappSending({ cutoff: 100, batchLimit: 50, networkChecksPerAccount: 4 });
    expect(completed).toEqual([other.id]);
    expect(warning).toHaveBeenCalledOnce();
    expect(warning).toHaveBeenCalledWith('[whatsapp] recovery-account-failed', 1);
    expect(JSON.stringify(warning.mock.calls)).not.toContain(held.accountId);
    expect(JSON.stringify(warning.mock.calls)).not.toContain('private-');
  } finally {
    warning.mockRestore();
  }
});

it('deletes accepted work without an origin draft in bounded account pages and preserves another account', async () => {
  const held = heldOperations(51);
  const otherStore = createPairingStore(held.db, 200);
  const other = activateWhatsapp(held.db, {
    e164: '+14155552700',
    storeId: otherStore.store_id,
    ownJid: '14155552700@s.whatsapp.net',
    lowerBound: 0,
    now: 200,
  });
  held.db
    .prepare(
      `INSERT INTO whatsapp_send_batches
    (id,account_id,draft_id,draft_revision,action,account_jid,account_generation,store_binding,
     target_jid,snapshot_json,created_at,recipient_proofs_json,recipient_target_kind)
    VALUES('other-batch',?,'discarded-other',1,'send','14155552700@s.whatsapp.net',?,? ,
      '14155552671@s.whatsapp.net','{}',201,'[]','existing-conversation')`,
    )
    .run(other.id, other.generation, otherStore.store_epoch);
  held.db
    .prepare(
      `INSERT INTO whatsapp_send_operations
    (id,batch_id,part_index,kind,request_digest,part_json,state,created_at,updated_at)
    VALUES('other-operation','other-batch',0,'text','digest','{}','uncertain',201,201)`,
    )
    .run();
  held.db
    .prepare(
      `INSERT INTO whatsapp_send_file_leases
    (operation_id,file_id,account_id,relative_path,filename,bytes,digest,expected_device,expected_inode)
    VALUES('operation-50','discarded-file',?,?, 'photo.jpg',12,'digest',123,456)`,
    )
    .run(held.accountId, `${held.accountId}/photo.jpg`);
  held.db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(held.accountId);
  await removeChatAccountState(held.db, held.accountId);
  expect(
    (
      held.db.prepare('SELECT count(*) n FROM whatsapp_send_batches WHERE account_id=?').get(held.accountId) as {
        n: number;
      }
    ).n,
  ).toBe(0);
  expect(
    (held.db.prepare('SELECT count(*) n FROM whatsapp_send_operations WHERE id=?').get('operation-50') as { n: number })
      .n,
  ).toBe(0);
  expect(
    (held.db.prepare('SELECT count(*) n FROM whatsapp_send_batches WHERE account_id=?').get(other.id) as { n: number })
      .n,
  ).toBe(1);
  expect(
    (
      held.db.prepare('SELECT count(*) n FROM whatsapp_send_operations WHERE id=?').get('other-operation') as {
        n: number;
      }
    ).n,
  ).toBe(1);
  expect(
    held.db
      .prepare(
        'SELECT account_id,relative_path,expected_device,expected_inode FROM chat_draft_file_cleanup WHERE account_id=?',
      )
      .all(held.accountId),
  ).toEqual([
    {
      account_id: held.accountId,
      relative_path: `${held.accountId}/photo.jpg`,
      expected_device: 123,
      expected_inode: 456,
    },
  ]);
});
