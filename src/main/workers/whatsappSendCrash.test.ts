import { createDevFixtures } from '../devFixtures';
import { installDevFixtures } from '../devFixturePort';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { build } from 'esbuild';
import { fork, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { open } from '../../db/index';
import { activateWhatsapp, whatsappStoreFor } from '../../db/whatsapp/whatsappAccounts';
import { acceptWhatsappSend } from '../../db/whatsapp/whatsappSendAttempts';
import { getWhatsappOperation } from '../../db/whatsapp/whatsappSendReads';
import { getWhatsappOperationExecution } from '../../db/whatsapp/whatsappSendExecution';
import { saveWhatsappPreparation } from '../../db/whatsapp/whatsappSendPreparation';
import { stageDraftFileIntents, draftFileRow } from '../../db/chat/chatDraftFiles';
import { getChatDraft } from '../../db/chat/chatDrafts';
import { copyChatDraftFile } from './chatDraftFileWorker';
import { openSelectedSourceFile } from '../storage/sourceFileSafety';
import { runWhatsappSendWorker, type WhatsappSendWorkerOptions } from './whatsappSendWorker';
import { publishWhatsappSend } from './whatsappSendPublication';
import { verifiedWhatsappFile } from '../storage/whatsappFileStore';
import { BrowserLeaseDeniedError, withWorkerAccountPage } from './browserLeaseClient';
import { retryWhatsappOperation } from '../../db/whatsapp/whatsappSendSuccessors';
import { whatsappPreparedAuthorization } from '../../db/whatsapp/whatsappSendActionLookup';
import type { AttachedBrowser, Page } from '../../shared/node/browser-session/attach';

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
  const account = activateWhatsapp(db, {
    e164: '+14155552699',
    rebind: true,
    ownJid: own,
    lowerBound: 0,
    now: 1,
  });
  const store = whatsappStoreFor(db, account.id)!;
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
      storeBinding: store.epoch,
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
    storeBinding: store.epoch,
    storeDir: join(dir, 'stores', store.account_id),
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
  const account = activateWhatsapp(db, {
    e164: '+14155552699',
    rebind: true,
    ownJid: own,
    lowerBound: 0,
    now: 1,
  });
  const store = whatsappStoreFor(db, account.id)!;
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
      storeBinding: store.epoch,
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
    storeBinding: store.epoch,
    storeDir: join(dir, 'fixture-store'),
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

/** The account's lease port and attach: a lease is granted, or denied. */
function pageLease(o: { deny?: boolean } = {}) {
  return {
    port: {
      async acquire() {
        if (o.deny) throw new BrowserLeaseDeniedError('not-usable');
        return { requestId: 'lease-1', targetId: 'target-1', endpoint: 'ws://127.0.0.1:1/devtools/browser/x' };
      },
      release: () => undefined,
    },
    attach: async () =>
      ({ pageByTarget: async () => ({}) as Page, close: async () => undefined }) as unknown as AttachedBrowser,
  };
}

const pageSpec = {
  endpoint: '',
  account: { provider: 'whatsapp' as const, accountKey: 'whatsapp:+14155552699' },
  origins: {
    signIn: 'http://web.whatsapp.localhost:1',
    app: { web: 'http://web.whatsapp.localhost:1' },
    siteDataDomains: [],
  },
};

it('on the browser path, a send whose page answer is lost is uncertain, is never sent again, and status only reads', async () => {
  const setup = accepted();
  const db = open(setup.dbPath);
  try {
    const calls = { execute: 0, status: 0 };
    const port = {
      executeOperation: async () => {
        calls.execute++;
        throw new Error('the page closed after the click');
      },
      operationStatus: async (lookup: { operationId: string }) => {
        calls.status++;
        const digest = getWhatsappOperationExecution(db, setup.context.accountId, lookup.operationId)!.wireRequest!
          .digest;
        return { operationId: lookup.operationId, state: 'uncertain' as const, requestDigest: digest };
      },
    };
    const context = { ...setup.context, browser: pageSpec };
    const options = {
      withPage: ((spec, run, signal) =>
        withWorkerAccountPage({ ...spec, feature: 'whatsapp.send' }, run, signal, pageLease())) as NonNullable<
        WhatsappSendWorkerOptions['withPage']
      >,
      browserPort: () => port,
    };
    const work = { action: 'execute' as const, operationId: setup.operationId, authorizationId: setup.authorizationId };
    expect((await runWhatsappSendWorker(db, work, context, options)).state).toBe('uncertain');
    await expect(runWhatsappSendWorker(db, work, context, options)).rejects.toThrow('whatsapp-send-already-claimed');
    expect(
      (await runWhatsappSendWorker(db, { action: 'check', operationId: setup.operationId }, context, options)).state,
    ).toBe('uncertain');
    expect(calls).toEqual({ execute: 1, status: 1 });
  } finally {
    db.close();
  }
});

it('on the browser path, a send is confirmed from the page', async () => {
  const setup = accepted();
  const db = open(setup.dbPath);
  try {
    const work = { action: 'execute' as const, operationId: setup.operationId, authorizationId: setup.authorizationId };
    const context = { ...setup.context, browser: pageSpec };
    let executed = 0;
    const port = {
      executeOperation: async (request: { operationId: string; requestDigest?: string; targetJid?: string }) => {
        executed++;
        return {
          operationId: request.operationId,
          state: 'acknowledged' as const,
          requestDigest: request.requestDigest!,
          nativeId: '3EB0PAGE0001',
          envelope: {
            kind: 'text',
            accountJid: setup.context.accountJid,
            nativeId: '3EB0PAGE0001',
            chatJid: request.targetJid,
            senderJid: setup.context.accountJid,
            serverTimestamp: new Date(60_000).toISOString(),
            wireMessage: { conversation: 'Hello' },
          },
        };
      },
      operationStatus: async () => {
        throw new Error('not used');
      },
    };
    const sent = await runWhatsappSendWorker(db, work, context, {
      withPage: (spec, run, signal) =>
        withWorkerAccountPage({ ...spec, feature: 'whatsapp.send' }, run, signal, pageLease()),
      browserPort: () => port,
    });
    expect(sent).toMatchObject({ state: 'sent', nativeMessageId: '3EB0PAGE0001' });
    expect(executed).toBe(1);
  } finally {
    db.close();
  }
});

// Value: protects=a Send after WhatsApp ended the session, before a check recorded it, says why it was not sent and
// can be retried; fails_when=the denied lease leaves the part prepared, so the composer waits with no reason and the
// main process reports source-check-failed; why_new=TODOS.md P2 (task 17.7); seam=pageLease({ deny: true })
it('on the browser path, a send whose account page is refused before its claim fails before dispatch, and Retry sends it', async () => {
  const setup = accepted();
  const db = open(setup.dbPath);
  try {
    const work = { action: 'execute' as const, operationId: setup.operationId, authorizationId: setup.authorizationId };
    const context = { ...setup.context, browser: pageSpec };
    let executed = 0;
    const port = {
      executeOperation: async (request: { operationId: string; requestDigest?: string; targetJid?: string }) => {
        executed++;
        return {
          operationId: request.operationId,
          state: 'acknowledged' as const,
          requestDigest: request.requestDigest!,
          nativeId: '3EB0PAGE0002',
          envelope: {
            kind: 'text',
            accountJid: setup.context.accountJid,
            nativeId: '3EB0PAGE0002',
            chatJid: request.targetJid,
            senderJid: setup.context.accountJid,
            serverTimestamp: new Date(60_000).toISOString(),
            wireMessage: { conversation: 'Hello' },
          },
        };
      },
      operationStatus: async () => {
        throw new Error('not used');
      },
    };
    const refused = await runWhatsappSendWorker(db, work, context, {
      withPage: (spec, run, signal) =>
        withWorkerAccountPage({ ...spec, feature: 'whatsapp.send' }, run, signal, pageLease({ deny: true })),
      browserPort: () => port,
    });
    expect(refused).toMatchObject({ state: 'failed-before-dispatch', errorCode: 'sign-in-needed' });
    expect(executed).toBe(0);
    // The same authority never sends; Retry after Reconnect makes a successor that does.
    await expect(
      runWhatsappSendWorker(db, work, context, {
        withPage: (spec, run, signal) =>
          withWorkerAccountPage({ ...spec, feature: 'whatsapp.send' }, run, signal, pageLease()),
        browserPort: () => port,
      }),
    ).rejects.toThrow();
    const retried = retryWhatsappOperation(
      db,
      {
        accountId: setup.context.accountId,
        operationId: setup.operationId,
        requestId: 'retry-after-reconnect',
        duplicateRiskApproved: false,
      },
      Date.now(),
    );
    const successor = retried.operations[0]!.id;
    const sent = await runWhatsappSendWorker(
      db,
      { action: 'execute', operationId: successor, authorizationId: whatsappPreparedAuthorization(db, successor)! },
      context,
      {
        withPage: (spec, run, signal) =>
          withWorkerAccountPage({ ...spec, feature: 'whatsapp.send' }, run, signal, pageLease()),
        browserPort: () => port,
      },
    );
    expect(sent).toMatchObject({ state: 'sent', nativeMessageId: '3EB0PAGE0002' });
    expect(executed).toBe(1);
  } finally {
    db.close();
  }
});
