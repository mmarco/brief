import { createDevFixtures } from '../devFixtures';
import { installDevFixtures } from '../devFixturePort';
import { wacliFixtureOptions } from '../../../tests/fixtures/helper-spawn';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { build } from 'esbuild';
import { fork, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { open } from '../../db/index';
import { activateWhatsapp, createPairingStore } from '../../db/whatsapp/whatsappAccounts';
import { acceptWhatsappSend } from '../../db/whatsapp/whatsappSendAttempts';
import { getWhatsappOperation } from '../../db/whatsapp/whatsappSendReads';
import { getWhatsappOperationExecution } from '../../db/whatsapp/whatsappSendExecution';
import { saveWhatsappPreparation } from '../../db/whatsapp/whatsappSendPreparation';
import { stageDraftFileIntents, draftFileRow } from '../../db/chat/chatDraftFiles';
import { getChatDraft } from '../../db/chat/chatDrafts';
import { copyChatDraftFile } from './chatDraftFileWorker';
import { openSelectedSourceFile } from '../storage/sourceFileSafety';
import { mirrorWhatsappOperationReceipts, runWhatsappSendWorker } from './whatsappSendWorker';
import { publishWhatsappSend } from './whatsappSendPublication';
import { verifiedWhatsappFile } from '../storage/whatsappFileStore';
import { WacliClient } from '../../connectors/whatsapp/wacli-client';
import { createWhatsappStoreOwnership } from './whatsappWorkOwnership';
import { disposeStore } from '../sources/whatsapp/pairing';
import { releaseWhatsappStore } from './whatsappStoreRelease';
import Database from 'better-sqlite3';

const made: string[] = [];
beforeEach(() => {
  if (process.platform === 'win32') installDevFixtures(createDevFixtures({ BRIEF_WHATSAPP_FIXTURE: '1' }));
});
afterEach(() => {
  if (process.platform === 'win32') installDevFixtures(null);
});
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function accepted() {
  const dir = mkdtempSync(join(tmpdir(), 'brief-whatsapp-crash-'));
  made.push(dir);
  const dbPath = join(dir, 'brief.db');
  const db = open(dbPath);
  const own = '14155552699@s.whatsapp.net';
  const peer = '14155552671@s.whatsapp.net';
  const store = createPairingStore(db, 1);
  const account = activateWhatsapp(db, {
    e164: '+14155552699',
    storeId: store.store_id,
    ownJid: own,
    lowerBound: 0,
    now: 1,
  });
  db.prepare(
    "INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,created_at,updated_at) VALUES('draft',?,'whatsapp',?,NULL,'Hello',1,1,1)",
  ).run(account.id, peer);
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
  const batch = acceptWhatsappSend(
    db,
    {
      draftId: 'draft',
      revision: 2,
      accountId: account.id,
      accountJid: own,
      accountGeneration: account.generation,
      storeBinding: store.store_epoch,
      targetJid: peer,
      text: 'Hello',
      mentions: [],
      quote: null,
      files: [],
    },
    3,
  );
  const operationId = batch.operations[0]!.id;
  const authorizationId = getWhatsappOperationExecution(db, account.id, operationId)!.authorization!.id;
  const context = {
    accountId: account.id,
    accountJid: own,
    accountGeneration: account.generation,
    storeBinding: store.store_epoch,
    storeDir: join(dir, 'stores', store.store_id),
    binaryPath: '/unused',
    draftFileRoot: join(dir, 'draft-files'),
  };
  db.close();
  return { dir, dbPath, operationId, authorizationId, context, peer };
}

async function acceptedFile(): Promise<ReturnType<typeof accepted>> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-whatsapp-crash-file-')));
  made.push(dir);
  const dbPath = join(dir, 'brief.db');
  const db = open(dbPath);
  const own = '14155552699@s.whatsapp.net';
  const peer = '14155552671@s.whatsapp.net';
  const store = createPairingStore(db, 1);
  const account = activateWhatsapp(db, {
    e164: '+14155552699',
    storeId: store.store_id,
    ownJid: own,
    lowerBound: 0,
    now: 1,
  });
  db.prepare(
    "INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,created_at,updated_at) VALUES('draft',?,'whatsapp',?,NULL,'',1,1,1)",
  ).run(account.id, peer);
  const original = join(dir, 'actual-file.txt');
  writeFileSync(original, 'actual accepted upload bytes');
  const selected = await openSelectedSourceFile(original);
  await selected.file.close();
  const row = stageDraftFileIntents(
    db,
    'draft',
    [{ filename: 'actual-file.txt', bytes: selected.identity.size }],
    2,
  )[0]!;
  const draftFileRoot = join(dir, 'draft-files');
  await copyChatDraftFile(db, draftFileRoot, { fileId: row.id, path: original, identity: selected.identity });
  const ready = draftFileRow(db, row.id)!;
  const revision = getChatDraft(db, 'draft')!.revision;
  saveWhatsappPreparation(
    db,
    'draft',
    revision,
    {
      version: 1,
      recipientProofs: [],
      conversationJid: peer,
      group: null,
      quote: null,
      mentions: [],
    },
    3,
  );
  const batch = acceptWhatsappSend(
    db,
    {
      draftId: 'draft',
      revision: revision + 1,
      accountId: account.id,
      accountJid: own,
      accountGeneration: account.generation,
      storeBinding: store.store_epoch,
      targetJid: peer,
      text: '',
      mentions: [],
      quote: null,
      files: [
        {
          id: row.id,
          sha256: ready.digest!,
          bytes: ready.bytes!,
          filename: ready.filename,
          mime: 'text/plain',
          presentation: 'document',
        },
      ],
    },
    4,
  );
  const operationId = batch.operations[0]!.id;
  const authorizationId = getWhatsappOperationExecution(db, account.id, operationId)!.authorization!.id;
  const context = {
    accountId: account.id,
    accountJid: own,
    accountGeneration: account.generation,
    storeBinding: store.store_epoch,
    storeDir: join(dir, 'fixture-store'),
    binaryPath: '/unused',
    draftFileRoot,
  };
  db.close();
  return { dir, dbPath, operationId, authorizationId, context, peer };
}

async function crashAt(
  phase: 'before-dispatch' | 'after-upload' | 'before-stdout' | 'after-ack' | 'after-source-ingest',
  setup: ReturnType<typeof accepted>,
): Promise<void> {
  const workerDir = mkdtempSync(join(process.cwd(), 'node_modules', '.brief-whatsapp-crash-'));
  made.push(workerDir);
  const worker = join(workerDir, 'worker.mjs');
  await build({
    stdin: {
      contents: `import { createDevFixtures } from ${JSON.stringify(resolve('src/main/devFixtures.ts'))};
import { installDevFixtures } from ${JSON.stringify(resolve('src/main/devFixturePort.ts'))};
installDevFixtures(createDevFixtures({ BRIEF_WHATSAPP_FIXTURE: '1' }));
import { open } from ${JSON.stringify(resolve('src/db/index.ts'))};
import { runWhatsappSendWorker } from ${JSON.stringify(resolve('src/main/workers/whatsappSendWorker.ts'))};
import { publishWhatsappSend } from ${JSON.stringify(resolve('src/main/workers/whatsappSendPublication.ts'))};
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
const db = open(process.argv[2]);
const work = JSON.parse(process.argv[3]);
const context = JSON.parse(process.argv[4]);
const phase = process.argv[5];
void runWhatsappSendWorker(db, work, context, {
  client: {
    executeOperation: async (request) => {
      if (phase === 'before-dispatch') {
        process.send?.({ barrier: phase });
        await new Promise(() => {});
      }
      if (phase === 'after-upload') {
        if (request.kind !== 'file' || !request.file ||
            createHash('sha256').update(readFileSync(request.file.path)).digest('hex') !== request.file.sha256)
          throw Error('actual-file-lease-not-preserved');
        process.send?.({ barrier: phase });
        await new Promise(() => {});
      }
      const acknowledged = { operationId: request.operationId, requestDigest: request.requestDigest,
        state: 'acknowledged', nativeId: 'native-crash', envelope: {
          kind: 'text', accountJid: context.accountJid, nativeId: 'native-crash',
          chatJid: ${JSON.stringify(setup.peer)}, senderJid: context.accountJid,
          serverTimestamp: '2026-10-16T20:00:00Z', wireMessage: { conversation: 'Hello' },
        } };
      if (phase === 'before-stdout') {
        writeFileSync(join(dirname(process.argv[2]), 'helper-ack.json'), JSON.stringify(acknowledged));
        process.send?.({ barrier: phase });
        await new Promise(() => {});
      }
      return acknowledged;
    },
    operationStatus: async () => { throw Error('unexpected status'); },
  },
  publish: async (own, operation, current) => {
    if (phase === 'after-source-ingest') await publishWhatsappSend(own, operation.id, current,
      join(dirname(process.argv[2]), 'source-files', 'whatsapp'), new AbortController().signal);
    process.send?.({ barrier: phase });
    await new Promise(() => {});
  },
}).catch((error) => { process.send?.({ error: String(error) }); process.exitCode = 1; });`,
      resolveDir: process.cwd(),
      loader: 'ts',
    },
    outfile: worker,
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    loader: { '.sql': 'text' },
  });
  const child: ChildProcess = fork(
    worker,
    [
      setup.dbPath,
      JSON.stringify({ action: 'execute', operationId: setup.operationId, authorizationId: setup.authorizationId }),
      JSON.stringify(setup.context),
      phase,
    ],
    {
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: { ...process.env, NODE_PATH: join(process.cwd(), 'node_modules') },
    },
  );
  let childStderr = '';
  child.stderr?.on('data', (data: Buffer) => {
    childStderr += data.toString();
  });
  try {
    await new Promise<void>((resolveBarrier, reject) => {
      const timer = setTimeout(() => reject(new Error(`worker-${phase}-barrier-timeout`)), 10_000);
      child.on('message', (message: unknown) => {
        const fact = message as { barrier?: string; error?: string };
        if (fact.error) {
          clearTimeout(timer);
          reject(new Error(fact.error));
        }
        if (fact.barrier === phase) {
          clearTimeout(timer);
          resolveBarrier();
        }
      });
      child.once('exit', () => {
        clearTimeout(timer);
        reject(new Error(`worker-ended-before-barrier: ${childStderr}`));
      });
    });
    await new Promise<void>((resolveExit, reject) => {
      child.once('exit', (_code, signal) =>
        signal === 'SIGKILL' ? resolveExit() : reject(new Error('worker-not-killed')),
      );
      child.kill('SIGKILL');
    });
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
}

it('an actual worker death before dispatch leaves one claimed authority uncertain', async () => {
  const setup = accepted();
  await crashAt('before-dispatch', setup);
  const db = open(setup.dbPath);
  try {
    expect(getWhatsappOperation(db, setup.context.accountId, setup.operationId)?.state).toBe('sending');
    const digest = getWhatsappOperationExecution(db, setup.context.accountId, setup.operationId)!.wireRequest!.digest;
    const result = await runWhatsappSendWorker(db, { action: 'check', operationId: setup.operationId }, setup.context, {
      client: {
        executeOperation: async () => {
          throw Error('second dispatch');
        },
        operationStatus: async () => ({
          operationId: setup.operationId,
          requestDigest: digest,
          state: 'uncertain' as const,
          reason: 'no exact acknowledgement',
        }),
      },
    });
    expect(result.state).toBe('uncertain');
    expect(
      db.prepare('SELECT count(*) AS n FROM whatsapp_send_authorizations WHERE operation_id=?').get(setup.operationId),
    ).toEqual({ n: 1 });
  } finally {
    db.close();
  }
}, 20_000);

it('an actual worker death after ack keeps Sent private until exact source publication', async () => {
  const setup = accepted();
  await crashAt('after-ack', setup);
  const db = open(setup.dbPath);
  try {
    expect(getWhatsappOperation(db, setup.context.accountId, setup.operationId)).toMatchObject({
      state: 'sent',
      synchronizationPending: true,
      nativeMessageId: 'native-crash',
    });
    const publish = (own: typeof db, operation: { id: string }) =>
      publishWhatsappSend(
        own,
        operation.id,
        setup.context,
        join(setup.dir, 'source-files', 'whatsapp'),
        new AbortController().signal,
      );
    await runWhatsappSendWorker(db, { action: 'check', operationId: setup.operationId }, setup.context, {
      client: {
        executeOperation: async () => {
          throw Error('second dispatch');
        },
        operationStatus: async () => {
          throw Error('status not needed after ack');
        },
      },
      publish,
    });
    expect(getWhatsappOperation(db, setup.context.accountId, setup.operationId)?.synchronizationPending).toBe(false);
    expect(db.prepare("SELECT count(*) AS n FROM whatsapp_messages WHERE message_id='native-crash'").get()).toEqual({
      n: 1,
    });
  } finally {
    db.close();
  }
}, 20_000);

it('an actual worker death after opening accepted file bytes does not authorize another dispatch', async () => {
  const setup = await acceptedFile();
  await crashAt('after-upload', setup);
  const db = open(setup.dbPath);
  try {
    const execution = getWhatsappOperationExecution(db, setup.context.accountId, setup.operationId)!;
    expect(execution.part.kind).toBe('file');
    expect(execution.operation.state).toBe('sending');
    const result = await runWhatsappSendWorker(db, { action: 'check', operationId: setup.operationId }, setup.context, {
      client: {
        executeOperation: async () => {
          throw Error('second upload or send');
        },
        operationStatus: async () => ({
          operationId: setup.operationId,
          requestDigest: execution.wireRequest!.digest,
          state: 'failed-before-dispatch' as const,
          reason: 'upload owner died',
        }),
      },
    });
    expect(result.state).toBe('failed-before-dispatch');
    expect(result.nativeMessageId).toBeNull();
    expect(
      db.prepare('SELECT count(*) AS n FROM whatsapp_send_authorizations WHERE operation_id=?').get(setup.operationId),
    ).toEqual({ n: 1 });
  } finally {
    db.close();
  }
}, 20_000);

it('an actual worker death between exact acknowledgement and stdout recovers by status only', async () => {
  const setup = accepted();
  await crashAt('before-stdout', setup);
  const db = open(setup.dbPath);
  try {
    expect(getWhatsappOperation(db, setup.context.accountId, setup.operationId)?.state).toBe('sending');
    const exact = JSON.parse(readFileSync(join(setup.dir, 'helper-ack.json'), 'utf8'));
    const publish = (own: typeof db, operation: { id: string }) =>
      publishWhatsappSend(
        own,
        operation.id,
        setup.context,
        join(setup.dir, 'source-files', 'whatsapp'),
        new AbortController().signal,
      );
    const result = await runWhatsappSendWorker(db, { action: 'check', operationId: setup.operationId }, setup.context, {
      client: {
        executeOperation: async () => {
          throw Error('second dispatch');
        },
        operationStatus: async () => exact,
      },
      publish,
    });
    expect(result.state).toBe('sent');
    expect(db.prepare("SELECT count(*) AS n FROM whatsapp_messages WHERE message_id='native-crash'").get()).toEqual({
      n: 1,
    });
  } finally {
    db.close();
  }
}, 20_000);

it('an actual worker death just after source ingestion leaves one normal record and no second send', async () => {
  const setup = accepted();
  await crashAt('after-source-ingest', setup);
  const db = open(setup.dbPath);
  try {
    expect(getWhatsappOperation(db, setup.context.accountId, setup.operationId)).toMatchObject({
      state: 'sent',
      synchronizationPending: false,
    });
    expect(db.prepare("SELECT count(*) AS n FROM whatsapp_messages WHERE message_id='native-crash'").get()).toEqual({
      n: 1,
    });
    await runWhatsappSendWorker(db, { action: 'check', operationId: setup.operationId }, setup.context, {
      client: {
        executeOperation: async () => {
          throw Error('second dispatch');
        },
        operationStatus: async () => {
          throw Error('status not needed after ack');
        },
      },
    });
    expect(db.prepare("SELECT count(*) AS n FROM whatsapp_messages WHERE message_id='native-crash'").get()).toEqual({
      n: 1,
    });
  } finally {
    db.close();
  }
}, 20_000);

it('an exact Sent check recovers a failed local file copy without another upload or send', async () => {
  const setup = await acceptedFile();
  const db = open(setup.dbPath);
  const sourceRoot = join(setup.dir, 'source-files', 'whatsapp');
  const nativeId = 'native-copy-retry';
  let uploads = 0;
  let sends = 0;
  let statusCalls = 0;
  const client = {
    executeOperation: async (request: { operationId: string; requestDigest?: string; kind: string }) => {
      uploads++;
      sends++;
      expect(request.kind).toBe('file');
      return {
        operationId: request.operationId,
        requestDigest: request.requestDigest!,
        state: 'acknowledged' as const,
        nativeId,
        envelope: {
          kind: 'document',
          accountJid: setup.context.accountJid,
          nativeId,
          chatJid: setup.peer,
          senderJid: setup.context.accountJid,
          serverTimestamp: '2026-10-16T20:00:01.123456789Z',
          wireMessage: {
            documentMessage: {
              url: 'https://media.example/owned',
              directPath: '/v/t',
              mediaKey: 'AQID',
              fileEncSha256: 'AQID',
              fileSha256: 'AQID',
              fileLength: '28',
              mimetype: 'text/plain',
              fileName: 'actual-file.txt',
              title: 'actual-file.txt',
            },
          },
        },
      };
    },
    operationStatus: async () => {
      statusCalls++;
      throw Error('status is not needed for an acknowledged Sent operation');
    },
  };
  try {
    const result = await runWhatsappSendWorker(
      db,
      { action: 'execute', operationId: setup.operationId, authorizationId: setup.authorizationId },
      setup.context,
      {
        client,
        publish: (own, operation, current) =>
          publishWhatsappSend(
            own,
            operation.id,
            { ...current, draftFileRoot: join(setup.dir, 'absent-draft-root') },
            sourceRoot,
            new AbortController().signal,
          ),
      },
    );
    expect(result).toMatchObject({ state: 'sent', synchronizationPending: true, nativeMessageId: nativeId });
    const failed = db
      .prepare(
        `SELECT d.attachment_id id,d.state FROM whatsapp_attachment_downloads d
       JOIN whatsapp_attachments a ON a.id=d.attachment_id
       JOIN whatsapp_messages m ON m.record_id=a.record_id WHERE m.message_id=?`,
      )
      .get(nativeId) as { id: string; state: string };
    expect(failed.state).toBe('failed');
    const publish = (own: typeof db, operation: { id: string }) =>
      publishWhatsappSend(own, operation.id, setup.context, sourceRoot, new AbortController().signal);
    const recovered = await runWhatsappSendWorker(
      db,
      { action: 'check', operationId: setup.operationId },
      setup.context,
      { client, publish },
    );
    expect(recovered).toMatchObject({ state: 'sent', synchronizationPending: false });
    expect(readFileSync((await verifiedWhatsappFile(db, sourceRoot, failed.id))!, 'utf8')).toBe(
      'actual accepted upload bytes',
    );
    await runWhatsappSendWorker(db, { action: 'check', operationId: setup.operationId }, setup.context, {
      client,
      publish,
    });
    expect({ uploads, sends, statusCalls }).toEqual({ uploads: 1, sends: 1, statusCalls: 0 });
    expect(db.prepare('SELECT count(*) AS n FROM whatsapp_messages WHERE message_id=?').get(nativeId)).toEqual({
      n: 1,
    });
    expect(
      db.prepare('SELECT count(*) AS n FROM whatsapp_attachment_downloads WHERE attachment_id=?').get(failed.id),
    ).toEqual({
      n: 1,
    });
  } finally {
    db.close();
  }
});

async function waitFor<T>(read: () => T | null, label: string): Promise<T> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const value = read();
    if (value !== null) return value;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error(`fixture-${label}-timeout`);
}

async function actualHelperCrash(
  setup: ReturnType<typeof accepted>,
  mode: 'upload' | 'ack',
): Promise<ReturnType<typeof accepted>['context']> {
  const binaryPath = resolve('seeds/wacli-fixture/wacli-stub.sh');
  const fixtureEnv = {
    WACLI_STUB_QR_MS: '0',
    ...(mode === 'upload' ? { WACLI_STUB_WAIT_UPLOAD: '1' } : { WACLI_STUB_WAIT_ACK: '1' }),
  };
  const context = { ...setup.context, binaryPath, fixtureEnv };
  const paired = new WacliClient({
    ...wacliFixtureOptions,
    binaryPath,
    storeDir: context.storeDir,
    fixtureEnv: { WACLI_STUB_QR_MS: '0' },
  });
  await paired.pair({});
  const workerDir = mkdtempSync(join(process.cwd(), 'node_modules', '.brief-whatsapp-actual-'));
  made.push(workerDir);
  const worker = join(workerDir, 'worker.mjs');
  await build({
    stdin: {
      contents: `import { createDevFixtures } from ${JSON.stringify(resolve('src/main/devFixtures.ts'))};
import { installDevFixtures } from ${JSON.stringify(resolve('src/main/devFixturePort.ts'))};
installDevFixtures(createDevFixtures({ BRIEF_WHATSAPP_FIXTURE: '1' }));
import { open } from ${JSON.stringify(resolve('src/db/index.ts'))};
import { runWhatsappSendWorker } from ${JSON.stringify(resolve('src/main/workers/whatsappSendWorker.ts'))};
const db = open(process.argv[2]);
const work = JSON.parse(process.argv[3]);
const context = JSON.parse(process.argv[4]);
void runWhatsappSendWorker(db, work, context).then(
  (value) => { process.send?.({ result: value }); },
  (error) => { process.send?.({ error: String(error) }); process.exitCode = 1; },
);`,
      resolveDir: process.cwd(),
      loader: 'ts',
    },
    outfile: worker,
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    loader: { '.sql': 'text' },
  });
  const child = fork(
    worker,
    [
      setup.dbPath,
      JSON.stringify({
        action: 'execute',
        operationId: setup.operationId,
        authorizationId: setup.authorizationId,
      }),
      JSON.stringify(context),
    ],
    { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] },
  );
  let childStderr = '';
  let workerError: string | null = null;
  let workerResult: string | null = null;
  child.on('message', (message: { error?: string; result?: { state: string; code?: string } }) => {
    if (message.error) workerError = message.error;
    if (message.result) workerResult = JSON.stringify({ state: message.result.state, code: message.result.code });
  });
  child.stderr?.on('data', (data: Buffer) => {
    childStderr += data.toString();
  });
  let helperPid = 0;
  try {
    const ownerPath = `${context.storeDir}.brief-owner/owner.json`;
    helperPid = await waitFor(() => {
      if (workerError) throw new Error('actual-worker-rejected: ' + workerError);
      if (child.exitCode !== null) throw new Error('actual-worker-exited: ' + workerResult + ' ' + childStderr);
      if (!existsSync(ownerPath)) return null;
      const owner = JSON.parse(readFileSync(ownerPath, 'utf8')) as {
        ownerPid: number;
        childPid: number | null;
      };
      return owner.ownerPid === child.pid && owner.childPid ? owner.childPid : null;
    }, 'child-owner');
    await waitFor(() => {
      if (mode === 'upload') {
        const path = join(context.storeDir, '.fixture-state.json');
        if (!existsSync(path)) return null;
        const state = JSON.parse(readFileSync(path, 'utf8')) as { briefUploads?: number };
        return state.briefUploads === 1 ? true : null;
      }
      const path = join(context.storeDir, 'wacli.db');
      if (!existsSync(path)) return null;
      const store = new Database(path, { readonly: true });
      try {
        const row = store.prepare('SELECT state FROM brief_operations WHERE operation_id=?').get(setup.operationId) as
          { state: string } | undefined;
        return row?.state === 'acknowledged' ? true : null;
      } finally {
        store.close();
      }
    }, mode);
    await new Promise<void>((resolveExit, reject) => {
      child.once('exit', (_code, signal) =>
        signal === 'SIGKILL' ? resolveExit() : reject(new Error(`actual-worker-ended: ${childStderr}`)),
      );
      child.kill('SIGKILL');
    });
    let quiet = false;
    const quiescence = createWhatsappStoreOwnership()
      .quiesce(context.storeDir)
      .then(() => {
        quiet = true;
      });
    await new Promise((resolve) => setTimeout(resolve, 120));
    if (process.platform !== 'win32') {
      expect(quiet).toBe(false);
      process.kill(helperPid, 'SIGKILL');
    }
    await Promise.race([
      quiescence,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('actual-helper-quiesce-timeout')), 10_000)),
    ]);
    expect(quiet).toBe(true);
    if (process.platform === 'win32') expect(() => process.kill(helperPid, 0)).toThrow();
    helperPid = 0;
    return context;
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    if (helperPid) {
      try {
        process.kill(helperPid, 'SIGKILL');
      } catch {
        /* already exited */
      }
    }
  }
}

it('real fixture upload survives worker death with a durable child barrier and status-only settlement', async () => {
  const setup = await acceptedFile();
  const context = await actualHelperCrash(setup, 'upload');
  const db = open(setup.dbPath);
  try {
    const result = await runWhatsappSendWorker(db, { action: 'check', operationId: setup.operationId }, context);
    expect(result.state).toBe('failed-before-dispatch');
    const state = JSON.parse(readFileSync(join(context.storeDir, '.fixture-state.json'), 'utf8')) as {
      briefUploads?: number;
      briefSends?: number;
    };
    expect(state.briefUploads).toBe(1);
    expect(state.briefSends ?? 0).toBe(0);
  } finally {
    db.close();
  }
}, 30_000);

it('real fixture ack before stdout survives worker death and publishes once after child quiescence', async () => {
  const setup = accepted();
  const context = await actualHelperCrash(setup, 'ack');
  const db = open(setup.dbPath);
  try {
    const result = await runWhatsappSendWorker(db, { action: 'check', operationId: setup.operationId }, context, {
      publish: (own, operation, current) =>
        publishWhatsappSend(
          own,
          operation.id,
          current,
          join(setup.dir, 'source-files', 'whatsapp'),
          new AbortController().signal,
        ),
    });
    expect(result.state).toBe('sent');
    expect(
      db.prepare('SELECT count(*) AS n FROM whatsapp_messages WHERE message_id=?').get(`fixture-${setup.operationId}`),
    ).toEqual({ n: 1 });
    const state = JSON.parse(readFileSync(join(context.storeDir, '.fixture-state.json'), 'utf8')) as {
      briefSends?: number;
    };
    expect(state.briefSends).toBe(1);
  } finally {
    db.close();
  }
}, 30_000);

it.each(['before-mirror', 'after-mirror'] as const)(
  'owned process death %s leaves helper acknowledgement recoverable before store release',
  async (phase) => {
    const setup = accepted();
    const context = await actualHelperCrash(setup, 'ack');
    const childDir = mkdtempSync(join(process.cwd(), 'node_modules', '.brief-whatsapp-release-'));
    made.push(childDir);
    const script = join(childDir, 'release.mjs');
    await build({
      stdin: {
        contents: `import { createDevFixtures } from ${JSON.stringify(resolve('src/main/devFixtures.ts'))};
import { installDevFixtures } from ${JSON.stringify(resolve('src/main/devFixturePort.ts'))};
installDevFixtures(createDevFixtures({ BRIEF_WHATSAPP_FIXTURE: '1' }));
import { open } from ${JSON.stringify(resolve('src/db/index.ts'))};
import { mirrorWhatsappOperationReceipts } from ${JSON.stringify(resolve('src/main/workers/whatsappSendWorker.ts'))};
import { createWhatsappStoreOwnership } from ${JSON.stringify(resolve('src/main/workers/whatsappWorkOwnership.ts'))};
const context = JSON.parse(process.argv[3]);
await createWhatsappStoreOwnership().retire(context.storeDir);
if (process.argv[4] === 'after-mirror') {
  const db = open(process.argv[2]);
  await mirrorWhatsappOperationReceipts(db, context);
  db.close();
}
process.send?.({ phase: process.argv[4] });
await new Promise(() => {});`,
        resolveDir: process.cwd(),
        loader: 'ts',
      },
      outfile: script,
      bundle: true,
      platform: 'node',
      format: 'esm',
      packages: 'external',
      loader: { '.sql': 'text' },
    });
    const child = fork(script, [setup.dbPath, JSON.stringify(context), phase], {
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    try {
      await Promise.race([
        new Promise<void>((resolveReady, reject) => {
          child.once('message', () => resolveReady());
          child.once('exit', () => reject(new Error('release-worker-ended-before-barrier')));
        }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('release-barrier-timeout')), 10_000)),
      ]);
      await new Promise<void>((resolveExit) => {
        child.once('exit', () => resolveExit());
        child.kill('SIGKILL');
      });
      const db = open(setup.dbPath);
      try {
        const state = JSON.parse(readFileSync(join(context.storeDir, '.fixture-state.json'), 'utf8')) as {
          briefSends?: number;
        };
        expect(state.briefSends).toBe(1);
        await disposeStore(
          { binaryPath: context.binaryPath, storesRoot: join(setup.dir, 'stores') },
          context.storeDir,
          false,
          async () => {
            await mirrorWhatsappOperationReceipts(db, context);
          },
        );
        expect(getWhatsappOperation(db, context.accountId, setup.operationId)?.state).toBe('sent');
        expect(existsSync(context.storeDir)).toBe(false);
      } finally {
        db.close();
      }
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  },
  30_000,
);

it.each(['after-proof', 'after-remove'] as const)(
  'owned release worker death %s replays only from the exact durable store proof',
  async (phase) => {
    const setup = accepted();
    const context = await actualHelperCrash(setup, 'ack');
    const childDir = mkdtempSync(join(process.cwd(), 'node_modules', '.brief-whatsapp-release-'));
    made.push(childDir);
    const script = join(childDir, 'release-proof.mjs');
    await build({
      stdin: {
        contents: `import { createDevFixtures } from ${JSON.stringify(resolve('src/main/devFixtures.ts'))};
import { installDevFixtures } from ${JSON.stringify(resolve('src/main/devFixturePort.ts'))};
installDevFixtures(createDevFixtures({ BRIEF_WHATSAPP_FIXTURE: '1' }));
import { open } from ${JSON.stringify(resolve('src/db/index.ts'))};
import { disposeStore } from ${JSON.stringify(resolve('src/main/sources/whatsapp/pairing.ts'))};
import { releaseWhatsappStore } from ${JSON.stringify(resolve('src/main/workers/whatsappStoreRelease.ts'))};
const context = JSON.parse(process.argv[3]);
const phase = process.argv[4];
const db = open(process.argv[2]);
const input = { storesRoot: ${JSON.stringify(join(setup.dir, 'stores'))}, storeDir: context.storeDir, binaryPath: context.binaryPath, unlink: false, retention: 'keep', context };
await releaseWhatsappStore(db, input, { dispose: async (beforeRemove) => {
  const confirmed = await disposeStore({ binaryPath: context.binaryPath, storesRoot: input.storesRoot }, context.storeDir, false, async () => {
    await beforeRemove();
    if (phase === 'after-proof') { process.send?.({ phase }); await new Promise(() => {}); }
  });
  if (phase === 'after-remove') { process.send?.({ phase }); await new Promise(() => {}); }
  return confirmed;
} });`,
        resolveDir: process.cwd(),
        loader: 'ts',
      },
      outfile: script,
      bundle: true,
      platform: 'node',
      format: 'esm',
      packages: 'external',
      loader: { '.sql': 'text' },
    });
    const child = fork(script, [setup.dbPath, JSON.stringify(context), phase], {
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    let childStderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      childStderr += chunk.toString();
    });
    try {
      await Promise.race([
        new Promise<void>((resolveReady, reject) => {
          child.once('message', () => resolveReady());
          child.once('exit', () => reject(new Error(`release-proof-worker-ended-before-barrier: ${childStderr}`)));
        }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('release-proof-barrier-timeout')), 10_000)),
      ]);
      await new Promise<void>((resolveExit) => {
        child.once('exit', () => resolveExit());
        child.kill('SIGKILL');
      });
      const db = open(setup.dbPath);
      try {
        expect(
          db
            .prepare('SELECT store_epoch FROM whatsapp_store_release_proofs WHERE store_id=?')
            .get(basename(context.storeDir)),
        ).toEqual({ store_epoch: context.storeBinding });
        const replay = await releaseWhatsappStore(db, {
          storesRoot: join(setup.dir, 'stores'),
          storeDir: context.storeDir,
          binaryPath: context.binaryPath,
          unlink: false,
          retention: 'keep',
          context,
        });
        expect(replay.confirmed).toBe(phase === 'after-proof');
        expect(existsSync(context.storeDir)).toBe(false);
        expect(getWhatsappOperation(db, context.accountId, setup.operationId)?.state).toBe('sent');
      } finally {
        db.close();
      }
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  },
  30_000,
);
