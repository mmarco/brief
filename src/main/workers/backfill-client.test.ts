/**
 * BackfillClient — the backfill protocol on top of UtilityClient.
 *
 * Forking, multiplexing, crash rejection and disposal are UtilityClient's and
 * are covered in utility-client.test.ts. What stays here is what only the
 * backfill protocol does: what a request carries across the boundary,
 * cancellation through an AbortSignal, the worker's error names, and the
 * Gmail token side channel. `utilityProcess.fork` needs a live Electron main
 * process, so the fork is injected.
 */

import { describe, expect, it } from 'vitest';
import {
  BACKFILL_PROGRESS_DEADLINE_MS,
  BackfillClient,
  EXEMPT_BLOCK_GRACE_MS,
  backfillProgressDeadlineMs,
  type WorkerHandle,
} from './backfill-client.js';
import type { BackfillPaths, BackfillSpec, WorkerToMain } from './backfill-protocol.js';
import { describeSyncError, safeSyncError } from '../sourceSyncErrors.js';
import { appleCalendarFailure, calendarPermissionState } from '../sources/apple-calendar/status.js';
import { AppleCalendarSourceError } from '../../connectors/apple-calendar/errors.js';

const PATHS: BackfillPaths = {
  dbPath: '/tmp/brief-test/brief.db',
  stateDir: '/tmp/brief-test/state',
};

const GMAIL: BackfillSpec = {
  kind: 'gmail',
  credentials: { clientId: 'c', clientSecret: 's' },
  tokens: {
    accessToken: 'a',
    refreshToken: 'r',
    expiresAtMs: 9999999999999,
    refreshTokenExpiresAtMs: null,
    scope: 'gmail.readonly',
  },
  gogBinaryPath: '/fixture/gog',
  gogHome: '/fixture/home',
  workDomains: [],
  sourceAccount: { id: 'account', key: 'me@example.test', generation: 1 },
};

const NOTES: BackfillSpec = {
  kind: 'apple-notes',
  noteStorePath: '/tmp/NoteStore.sqlite',
  sourceModel: { activate: false, controlGeneration: 1 },
};

const RESULT = {
  batchesProcessed: 1,
  contactsSeen: 0,
  contentSeen: 7,
  durationMs: 12,
};

/** A fake worker: records what it was sent, lets the test drive replies. */
class FakeWorker implements WorkerHandle {
  readonly sent: unknown[] = [];
  killed = false;
  private onMessage: ((m: unknown) => void) | undefined;
  private onExit: ((c: number) => void) | undefined;

  postMessage(msg: unknown): void {
    this.sent.push(msg);
  }
  on(event: 'message' | 'exit', cb: (arg: never) => void): void {
    if (event === 'message') this.onMessage = cb as (m: unknown) => void;
    else this.onExit = cb as (c: number) => void;
  }
  kill(): boolean {
    this.killed = true;
    return true;
  }
  reply(msg: WorkerToMain): void {
    this.onMessage?.(msg);
  }
  exit(code: number): void {
    this.onExit?.(code);
  }
  /** The id the client assigned to the Nth request it sent. */
  idAt(n: number): number {
    return (this.sent[n] as { id: number }).id;
  }
}

function makeClient(over?: Partial<ConstructorParameters<typeof BackfillClient>[0]>) {
  const workers: FakeWorker[] = [];
  const client = new BackfillClient({
    workerPath: '/build/backfill-worker.js',
    paths: PATHS,
    fork: () => {
      const w = new FakeWorker();
      workers.push(w);
      return w;
    },
    ...over,
  });
  return { client, workers, current: (): FakeWorker => workers[workers.length - 1]! };
}
it('routes only trusted Knowledge file selections and returns a main-only verified path', async () => {
  const { client, current } = makeClient();
  const copied = client.knowledgeFiles({
    action: 'copy',
    selections: [{ path: '/picked/report.pdf', name: 'report.pdf' }],
  });
  const worker = current();
  expect(worker.sent[0]).toMatchObject({
    type: 'knowledge-files',
    paths: PATHS,
    work: { action: 'copy', selections: [{ path: '/picked/report.pdf', name: 'report.pdf' }] },
  });
  worker.reply({
    id: worker.idAt(0),
    type: 'knowledge-files-done',
    result: {
      action: 'copy',
      files: [{ state: 'ready', id: 'owned-id', name: 'report.pdf' }],
    },
  });
  expect(await copied).toEqual({ action: 'copy', files: [{ state: 'ready', id: 'owned-id', name: 'report.pdf' }] });
  const verified = client.knowledgeFiles({ action: 'verify', id: 'owned-id' });
  worker.reply({
    id: worker.idAt(1),
    type: 'knowledge-files-done',
    result: { action: 'verify', path: '/owned/owned-id.bin' },
  });
  expect(await verified).toEqual({ action: 'verify', path: '/owned/owned-id.bin' });
});
it('routes named local marking, acceptance/progress and cancellation without a provider spec', async () => {
  const { client, current } = makeClient();
  const seen: number[] = [];
  const result = client.chatMarkRead({ action: 'start', scope: { sources: ['slack'], accountIds: [] } }, (job) =>
    seen.push(job.processed),
  );
  const worker = current(),
    id = worker.idAt(0);
  expect(worker.sent[0]).toMatchObject({
    type: 'chat-mark-read',
    action: 'start',
    scope: { sources: ['slack'], accountIds: [] },
  });
  expect(worker.sent[0]).not.toHaveProperty('spec');
  const job = { id: 'job', state: 'running' as const, total: 100, processed: 0, skipped: 0, error: null };
  worker.reply({ id, type: 'chat-read-progress', job });
  worker.reply({ id, type: 'chat-read-progress', job: { ...job, processed: 50 } });
  const cancel = client.chatMarkRead({ action: 'cancel', jobId: 'job' }, () => {}),
    cancelId = worker.idAt(1);
  worker.reply({ id: cancelId, type: 'chat-read-done', job: { ...job, processed: 50, state: 'cancelled' } });
  worker.reply({ id, type: 'chat-read-done', job: { ...job, processed: 50, state: 'cancelled' } });
  expect((await result).state).toBe('cancelled');
  await cancel;
  expect(seen).toEqual([0, 50]);
  void client.dispose();
});

it('routes iMessage draft-file inspection through the existing file owner', async () => {
  const { client, current } = makeClient();
  const pending = client.inspectImessageDraftFile('/owned/drafts', 'file-one', 'account-one');
  const worker = current();
  expect(worker.sent[0]).toMatchObject({
    type: 'chat-draft-files',
    action: 'inspect-imessage',
    root: '/owned/drafts',
    fileId: 'file-one',
    accountId: 'account-one',
    paths: PATHS,
  });
  const file = { id: 'file-one', filename: 'note.txt', bytes: 5, sha256: 'abc' };
  worker.reply({ id: worker.idAt(0), type: 'chat-files-done', result: { file } });
  await expect(pending).resolves.toEqual(file);
  void client.dispose();
});

describe('BackfillClient', () => {
  it('sends the spec, the paths and the window the worker cannot derive', async () => {
    const { client, current } = makeClient();
    const p = client.run(NOTES);
    expect(current().sent[0]).toEqual({
      id: expect.any(Number),
      type: 'backfill',
      spec: NOTES,
      paths: PATHS,
      // Main owns the per-connector config files; the worker cannot read
      // them, so the window has to cross the boundary explicitly.
      windowStartMs: expect.any(Number),
      // app.getLocaleCountryCode() exists only in main; none passed here.
      phoneRegion: '',
    });
    current().reply({ id: current().idAt(0), type: 'done', result: RESULT });
    await expect(p).resolves.toEqual(RESULT);
  });

  it("carries the Mac's region for phone formatting, which only main can read", async () => {
    const { client, current } = makeClient();
    const p = client.run(NOTES, { phoneRegion: 'BR' });
    expect((current().sent[0] as { phoneRegion: string }).phoneRegion).toBe('BR');
    current().reply({ id: current().idAt(0), type: 'done', result: RESULT });
    await p;
  });

  it('carries a cooperative page budget only when requested', async () => {
    const { client, current } = makeClient();
    const p = client.run(NOTES, { maxCommittedPages: 1 });
    expect(current().sent[0]).toMatchObject({ maxCommittedPages: 1 });
    current().reply({
      id: current().idAt(0),
      type: 'done',
      result: { ...RESULT, accountOutcomes: [{ accountId: 'account', generation: 1, state: 'yielded' }] },
    });
    await expect(p).resolves.toMatchObject({ accountOutcomes: [{ state: 'yielded' }] });
  });

  it("carries the connector's configured window, not upsert's default", async () => {
    // The bug this catches: nothing passed windowStartMs, so upsertBatch fell
    // back to 365 days and a user on the 24-month setting had the connector
    // fetch two years while the index silently discarded the older one.
    const { client, current } = makeClient();
    const p = client.run({
      kind: 'imessage',
      sourceAccount: { id: 'acct', key: 'fixture:imsg-stub', generation: 1 },
      binaryPath: '/tmp/imsg',
      chatDbPath: '/tmp/chat.db',
      attachmentsRoot: '/tmp/Attachments',
      backfillDays: 730,
    });
    const sent = current().sent[0] as { windowStartMs: number };
    const daysBack = (Date.now() - sent.windowStartMs) / 86_400_000;
    expect(daysBack).toBeGreaterThan(700);
    current().reply({ id: current().idAt(0), type: 'done', result: RESULT });
    await p;
  });

  it('an aborted signal cancels the in-flight request in the worker', async () => {
    // run() never returns the request id, so a signal is the ONLY way a
    // caller can reach cancel(). Without this, brief:cancelConnect aborted
    // main's controller while the worker kept fetching.
    const { client, current } = makeClient();
    const abort = new AbortController();
    const p = client.run(NOTES, { signal: abort.signal });
    const id = current().idAt(0);

    abort.abort();
    await new Promise((r) => setTimeout(r, 0));

    expect(current().sent).toContainEqual({ id, type: 'cancel' });
    current().reply({ id, type: 'done', result: RESULT });
    await p;
  });

  it('rejects with the worker-reported error name and message', async () => {
    const { client, current } = makeClient();
    const p = client.run(NOTES);
    current().reply({
      id: current().idAt(0),
      type: 'error',
      message: 'Reconnect needed',
      name: 'GmailAuthRevokedError',
    });
    await expect(p).rejects.toThrow('Reconnect needed');
    await p.catch((e: Error) => expect(e.name).toBe('GmailAuthRevokedError'));
  });

  it('preserves safe per-account results for a mixed store run and does not mistake yielded for success', async () => {
    const { client, current } = makeClient();
    const p = client.run(NOTES);
    current().reply({
      id: current().idAt(0),
      type: 'error',
      message: 'source-check-failed',
      name: 'Error',
      category: 'transient',
      code: 'source-check-failed',
      retryAfterMs: 7000,
      accountOutcomes: [
        { accountId: 'healthy', generation: 2, state: 'completed', checkedAt: 100 },
        { accountId: 'failed', generation: 3, state: 'failed', errorCode: 'source-check-failed' },
      ],
    });
    await expect(p).rejects.toMatchObject({
      category: 'transient',
      retryAfterMs: 7000,
      accountOutcomes: [
        { accountId: 'healthy', generation: 2, state: 'completed', checkedAt: 100 },
        { accountId: 'failed', generation: 3, state: 'failed', errorCode: 'source-check-failed' },
      ],
    });
    const next = client.run(NOTES);
    current().reply({
      id: current().idAt(1),
      type: 'done',
      result: { ...RESULT, accountOutcomes: [{ accountId: 'partial', generation: 3, state: 'yielded' }] },
    });
    await expect(next).resolves.toMatchObject({ accountOutcomes: [{ state: 'yielded' }] });
  });

  it('round-trips an EventKit status as a fixed enum so Calendar still shows add-only access', async () => {
    const { client, current } = makeClient();
    const p = client.run(NOTES);
    // Exactly what the worker's withAbort sends for a refused read.
    current().reply({
      id: current().idAt(0),
      type: 'error',
      ...safeSyncError(new AppleCalendarSourceError('apple-calendar-access-denied', 'writeOnly')),
    });
    const err = await p.catch((e: unknown) => e);
    expect(err).toMatchObject({ message: 'apple-calendar-access-denied', detail: 'writeOnly' });
    const failure = appleCalendarFailure(err);
    expect(failure).toMatchObject({ kind: 'access', status: 'writeOnly' });
    if (failure.kind === 'access') expect(calendarPermissionState(failure.status)).toBe('denied');
  });

  it('maps an iMessage permission failure to its safe category without carrying the path', async () => {
    const { client, current } = makeClient();
    const p = client.run(NOTES);
    current().reply({
      id: current().idAt(0),
      type: 'error',
      ...safeSyncError(new Error('imsg error 23: authorization denied for /Users/me/Library/Messages/chat.db')),
    });
    const err = await p.catch((e: unknown) => e);
    expect(JSON.stringify({ ...(err as object), message: (err as Error).message })).not.toContain('/Users/me');
    expect(safeSyncError(err)).toMatchObject({ category: 'permission', code: 'permission-denied' });
  });

  it('rebuilds a worker error carrying the worker-side origin, so main logs the frame that threw', async () => {
    const { client, current } = makeClient();
    const p = client.run(NOTES);
    current().reply({
      id: current().idAt(0),
      type: 'error',
      name: 'Error',
      message: 'source-check-failed',
      code: 'source-check-failed',
      origin: { className: 'TypeError', frame: 'main/appleNotesSourceDriver.js:88:21' },
    });
    const err = await p.catch((e: unknown) => e);
    expect(err).toMatchObject({ origin: { className: 'TypeError', frame: 'main/appleNotesSourceDriver.js:88:21' } });
    expect(describeSyncError(err)).toBe('source-check-failed (TypeError at main/appleNotesSourceDriver.js:88:21)');
  });

  it('drops an origin that is not a class name and a build path', async () => {
    const { client, current } = makeClient();
    const p = client.run(NOTES);
    current().reply({
      id: current().idAt(0),
      type: 'error',
      name: 'Error',
      message: 'source-check-failed',
      origin: { className: 'Error', frame: 'private body text' },
    });
    const err = await p.catch((e: unknown) => e);
    expect(err).not.toHaveProperty('origin');
  });

  it('drops a detail outside the fixed enum and never carries unknown text', async () => {
    const { client, current } = makeClient();
    const p = client.run(NOTES);
    const safe = safeSyncError(Object.assign(new Error('private body text'), { detail: 'private detail' }));
    expect(safe).not.toHaveProperty('detail');
    current().reply({ id: current().idAt(0), type: 'error', ...safe, detail: 'private detail' as unknown as 'denied' });
    const err = await p.catch((e: unknown) => e);
    expect(err).not.toHaveProperty('detail');
    expect((err as Error).message).toBe('source-check-failed');
  });

  it('forwards refreshed Gmail tokens to main WITHOUT settling the request', async () => {
    // safeStorage lives in main, so this callback is the only path by which a
    // refreshed token reaches disk. The backfill must keep running.
    const seen: unknown[] = [];
    const { client, current } = makeClient({ onGoogleTokens: (u) => seen.push(u) });
    const p = client.run(GMAIL);
    const tokens = { accessToken: 'a', refreshToken: 'r', expiresAt: 1 } as never;
    current().reply({ id: current().idAt(0), type: 'tokens-updated', source: 'gmail', basis: 'b', tokens });

    expect(seen).toEqual([
      {
        source: 'gmail',
        basis: 'b',
        tokens,
        ...(GMAIL.kind === 'gmail' && GMAIL.sourceAccount ? { account: GMAIL.sourceAccount } : {}),
      },
    ]);
    let settled = false;
    void p.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await Promise.resolve();
    expect(settled).toBe(false);

    current().reply({ id: current().idAt(0), type: 'done', result: RESULT });
    await expect(p).resolves.toEqual(RESULT);
  });

  it('a progress message settles nothing', async () => {
    const seen: unknown[] = [];
    const { client, current } = makeClient({ onSourceProgress: (progress) => seen.push(progress) });
    const p = client.run(NOTES);
    const id = current().idAt(0);
    current().reply({
      id,
      type: 'progress',
      source: 'apple-notes',
      contentSeen: 3,
      accountOutcome: { accountId: 'account', generation: 1, state: 'committed' },
    });
    expect(seen).toEqual([
      { spec: NOTES, accountOutcome: { accountId: 'account', generation: 1, state: 'committed' } },
    ]);
    current().reply({ id, type: 'done', result: RESULT });
    await expect(p).resolves.toEqual(RESULT);
  });

  it('forwards progress reports with the run spec', async () => {
    const seen: unknown[] = [];
    const { client, current } = makeClient({ onSourceProgress: (progress) => seen.push(progress) });
    const p = client.run(GMAIL);
    const id = current().idAt(0);
    const imports = [
      { accountId: null, progress: { step: 'reading' as const, read: { noun: 'messages' as const, count: 40 } } },
    ];
    current().reply({ id, type: 'progress', source: 'unknown', contentSeen: 0, imports });
    current().reply({ id, type: 'progress', source: 'unknown', contentSeen: 0 });
    expect(seen).toEqual([{ spec: GMAIL, imports }]);
    current().reply({ id, type: 'done', result: RESULT });
    await expect(p).resolves.toEqual(RESULT);
    // A late report for a settled run reaches nobody.
    current().reply({ id, type: 'progress', source: 'unknown', contentSeen: 0, imports });
    expect(seen).toHaveLength(1);
  });

  it('cancel targets the in-flight id', async () => {
    const { client, current } = makeClient();
    const p = client.run(NOTES);
    const id = current().idAt(0);
    client.cancel(id);
    expect(current().sent[1]).toEqual({ id, type: 'cancel' });
    current().reply({ id, type: 'error', message: 'aborted', name: 'AbortError' });
    await expect(p).rejects.toThrow('aborted');
  });

  it('rejects every in-flight backfill with a backfill-labelled message when the worker dies', async () => {
    const { client, current } = makeClient();
    const a = client.run(NOTES);
    const b = client.run(NOTES);
    current().exit(134); // SIGABRT — a decoder crash
    await expect(a).rejects.toThrow(/backfill worker exited \(code 134\)/);
    await expect(b).rejects.toThrow(/exited \(code 134\)/);
  });

  it('dispose kills the worker, resolves on its exit, and the next run forks again', async () => {
    const { client, workers, current } = makeClient();
    void client.run(NOTES).catch(() => undefined);
    const first = current();
    const disposed = client.dispose();
    expect(first.killed).toBe(true);

    const p = client.run(NOTES);
    expect(workers).toHaveLength(2);
    first.exit(0);
    await disposed;

    current().reply({ id: current().idAt(0), type: 'done', result: RESULT });
    await expect(p).resolves.toEqual(RESULT);
  });
});

it('drops unsolicited, cancelled and completed request token notifications', async () => {
  const seen: unknown[] = [];
  const { client, current } = makeClient({ onGoogleTokens: (u) => seen.push(u) });
  const controller = new AbortController();
  const p = client.run(GMAIL, { signal: controller.signal });
  const id = current().idAt(0),
    tokens = GMAIL.kind === 'gmail' ? GMAIL.tokens : undefined!;
  current().reply({ id: id + 1, type: 'tokens-updated', source: 'gmail', basis: 'b', tokens });
  expect(seen).toEqual([]);
  controller.abort();
  current().reply({ id, type: 'tokens-updated', source: 'gmail', basis: 'b', tokens });
  expect(seen).toEqual([]);
  current().reply({ id, type: 'done', result: RESULT });
  await p;
  current().reply({ id, type: 'tokens-updated', source: 'gmail', basis: 'b', tokens });
  expect(seen).toEqual([]);
});

describe('BackfillClient: the iMessage source path', () => {
  const IMESSAGE = {
    kind: 'imessage' as const,
    sourceAccount: { id: 'acct-1', key: 'messages-store:/Users/me/Library/Messages/chat.db', generation: 7 },
    binaryPath: '/bundle/imsg',
    chatDbPath: '/Users/me/Library/Messages/chat.db',
    attachmentsRoot: '/Users/me/Library/Messages/Attachments',
    backfillDays: 365,
  };
  it('carries account, generation, the probed store, the attachments root, paths and region to the worker', async () => {
    const { client, current } = makeClient();
    const p = client.run(IMESSAGE, { phoneRegion: 'US' });
    expect(current().sent[0]).toMatchObject({ type: 'backfill', spec: IMESSAGE, paths: PATHS, phoneRegion: 'US' });
    current().reply({ id: current().idAt(0), type: 'done', result: RESULT });
    await expect(p).resolves.toEqual(RESULT);
  });
  it('an aborted iMessage run cancels its worker request', async () => {
    const { client, current } = makeClient();
    const abort = new AbortController();
    const p = client.run(IMESSAGE, { signal: abort.signal });
    abort.abort();
    await new Promise((r) => setTimeout(r, 0));
    expect(current().sent[1]).toEqual({ id: current().idAt(0), type: 'cancel' });
    current().reply({ id: current().idAt(0), type: 'error', message: 'aborted', name: 'AbortError' });
    await expect(p).rejects.toThrow('aborted');
  });
  it('deleteSourceData asks the worker to remove one account and resolves with the count', async () => {
    const { client, current } = makeClient();
    const p = client.deleteSourceData('imessage', 'acct-1');
    expect(current().sent[0]).toEqual({
      id: expect.any(Number),
      type: 'delete-source-data',
      source: 'imessage',
      accountId: 'acct-1',
      paths: PATHS,
    });
    current().reply({ id: current().idAt(0), type: 'source-data-deleted', result: { removed: 42 } });
    await expect(p).resolves.toEqual({ removed: 42 });
  });
  it('purgeSourceRecords sends only the job identity and resolves with its content-free status', async () => {
    const { client, current } = makeClient();
    const p = client.purgeSourceRecords('job-1');
    expect(current().sent[0]).toEqual({
      id: expect.any(Number),
      type: 'purge-source-records',
      jobId: 'job-1',
      paths: PATHS,
    });
    const status = {
      jobId: 'job-1',
      recordId: 'r1',
      accountId: 'acct-1',
      source: 'gmail' as const,
      status: 'pending' as const,
      phase: 'files' as const,
      errorCode: 'file-cleanup-pending' as const,
    };
    current().reply({ id: current().idAt(0), type: 'source-records-purged', result: status });
    await expect(p).resolves.toEqual(status);
  });
  it('backfillSourceVersions asks for one bounded upgrade page and resolves with its page result and progress', async () => {
    const { client, current } = makeClient();
    const p = client.backfillSourceVersions();
    expect(current().sent[0]).toEqual({ id: expect.any(Number), type: 'backfill-source-versions', paths: PATHS });
    const result = {
      processed: 50,
      done: false,
      status: { complete: false, phase: 'context-items' as const, examined: 120, skipped: 0 },
    };
    current().reply({ id: current().idAt(0), type: 'source-versions-backfilled', result });
    await expect(p).resolves.toEqual(result);
  });
});

describe('BackfillClient: Google Calendar', () => {
  const CALENDAR: BackfillSpec = {
    kind: 'google-calendar',
    credentials: { clientId: 'c', clientSecret: 's' },
    tokens: {
      accessToken: 'a',
      refreshToken: 'r',
      expiresAtMs: 9999999999999,
      refreshTokenExpiresAtMs: null,
      scope: 'calendar.readonly',
    },
    workDomains: ['acme.test'],
    sourceAccount: { id: 'cal-account', key: 'me@example.test', generation: 4 },
  };

  it('sends the account, generation and work domains, and no paths or fixture', () => {
    const { client, current } = makeClient();
    void client.run(CALENDAR).catch(() => undefined);
    const sent = current().sent.at(-1) as { spec: BackfillSpec };
    expect(sent.spec).toEqual(CALENDAR);
    expect(Object.keys(sent.spec).sort()).toEqual(['credentials', 'kind', 'sourceAccount', 'tokens', 'workDomains']);
  });

  it('forwards a refreshed credential with its source, account and basis, only while the request lives', async () => {
    const seen: unknown[] = [];
    const { client, current } = makeClient({ onGoogleTokens: (u) => seen.push(u) });
    const controller = new AbortController();
    const p = client.run(CALENDAR, { signal: controller.signal });
    const id = current().idAt(0);
    const tokens = { ...(CALENDAR.kind === 'google-calendar' ? CALENDAR.tokens : undefined!), accessToken: 'b' };
    current().reply({ id, type: 'tokens-updated', source: 'google-calendar', basis: 'basis', tokens });
    expect(seen).toEqual([
      {
        source: 'google-calendar',
        basis: 'basis',
        tokens,
        account: { id: 'cal-account', key: 'me@example.test', generation: 4 },
      },
    ]);
    controller.abort();
    current().reply({ id, type: 'tokens-updated', source: 'google-calendar', basis: 'basis', tokens });
    expect(seen).toHaveLength(1);
    current().reply({ id, type: 'done', result: RESULT });
    await p.catch(() => undefined);
  });
});

describe('BackfillClient: Google Contacts refresh fence', () => {
  it('forwards a worker refresh only for the live Contacts account and request', async () => {
    const seen: unknown[] = [];
    const { client, current } = makeClient({ onGoogleTokens: (update) => seen.push(update) });
    const controller = new AbortController();
    const tokens = {
      accessToken: 'a',
      refreshToken: 'r',
      expiresAtMs: 9999999999999,
      refreshTokenExpiresAtMs: null,
      scope: 'https://www.googleapis.com/auth/contacts.readonly',
    };
    const spec: BackfillSpec = {
      kind: 'google-contacts',
      credentials: { clientId: 'c', clientSecret: 's' },
      tokens,
      sourceAccount: { id: 'contacts-account', key: 'me@example.test', generation: 8 },
    };
    const promise = client.run(spec, { signal: controller.signal });
    const id = current().idAt(0);
    current().reply({ id, type: 'tokens-updated', source: 'google-contacts', basis: 'basis', tokens });
    expect(seen).toEqual([{ source: 'google-contacts', basis: 'basis', tokens, account: spec.sourceAccount }]);
    controller.abort();
    current().reply({ id, type: 'tokens-updated', source: 'google-contacts', basis: 'basis', tokens });
    expect(seen).toHaveLength(1);
    current().reply({ id, type: 'done', result: RESULT });
    await promise.catch(() => undefined);
  });
});

it('routes local draft-file progress and verification paths only inside the main-worker protocol', async () => {
  const { client, current } = makeClient();
  const progress: unknown[] = [];
  const promise = client.chatDraftFiles(
    {
      action: 'copy',
      selections: [
        { fileId: 'a'.repeat(64), path: '/owned/native/file', identity: { device: 1, inode: 2, size: 3, mtimeMs: 4 } },
      ],
    },
    '/owned/private',
    (p) => progress.push(p),
  );
  const worker = current(),
    id = worker.idAt(0);
  expect(worker.sent[0]).toMatchObject({
    type: 'chat-draft-files',
    action: 'copy',
    root: '/owned/private',
    paths: PATHS,
  });
  expect(worker.sent[0]).not.toHaveProperty('spec');
  const p = {
    fileId: 'a'.repeat(64),
    draftId: 'local-draft',
    accountId: 'account',
    copied: 3,
    total: 3,
    state: 'ready' as const,
  };
  worker.reply({ id, type: 'chat-file-progress', progress: p });
  worker.reply({ id, type: 'chat-files-done', result: {} });
  await expect(promise).resolves.toEqual({});
  expect(progress).toEqual([p]);
  const verify = client.chatDraftFiles({ action: 'verify', fileId: 'a'.repeat(64) }, '/owned/private');
  worker.reply({ id: worker.idAt(1), type: 'chat-files-done', result: { path: '/owned/private/verified' } });
  await expect(verify).resolves.toEqual({ path: '/owned/private/verified' });
});

it('retains committed catalog account reports on a worker failure', async () => {
  const { client, current } = makeClient();
  const pending = client.run(NOTES);
  current().reply({
    id: current().idAt(0),
    type: 'error',
    message: 'later-failure',
    name: 'Error',
    changedAccounts: [],
    chatCatalogAccounts: ['affected'],
  });
  await expect(pending).rejects.toMatchObject({ changedAccounts: [], chatCatalogAccounts: ['affected'] });
});

// Value: protects=a Contact decision's pass reaches the worker as its own request and a dead worker is forked for it (contact-consolidation delta, "the background process is down"); fails_when=the request carries more than the decision's work or waits for an existing worker; why_new=decisions moved off main (refactoring-roadmap-2026-10 D8); seam=fake fork
it('clusterContacts sends the decision work, resolves on the pass, and forks a worker that had exited', async () => {
  const { client, workers, current } = makeClient();
  const first = client.clusterContacts({ demote: [{ kind: 'email', value: 'kid@example.test' }] });
  expect(current().sent[0]).toEqual({
    id: expect.any(Number),
    type: 'contact-cluster',
    work: { demote: [{ kind: 'email', value: 'kid@example.test' }] },
    paths: PATHS,
  });
  const result = { contacts: 2, refused: false, stale: false, ms: 3 };
  current().reply({ id: current().idAt(0), type: 'contacts-clustered', result });
  await expect(first).resolves.toEqual(result);
  current().exit(1);
  const second = client.clusterContacts({});
  expect(workers).toHaveLength(2);
  current().reply({ id: current().idAt(0), type: 'contacts-clustered', result });
  await expect(second).resolves.toEqual(result);
});

/** A fake monotonic clock whose sweep runs only when the test ticks it. */
function fakeClock() {
  let now = 0;
  const sweeps = new Set<() => void>();
  return {
    clock: {
      now: () => now,
      every: (fn: () => void) => {
        sweeps.add(fn);
        return () => {
          sweeps.delete(fn);
        };
      },
    },
    tick(ms: number): void {
      now += ms;
      for (const fn of [...sweeps]) fn();
    },
    sweeping: (): number => sweeps.size,
  };
}

const IMSG: BackfillSpec = {
  kind: 'imessage',
  sourceAccount: { id: 'acct', key: 'fixture:imsg-stub', generation: 1 },
  binaryPath: '/tmp/imsg',
  chatDbPath: '/tmp/chat.db',
  attachmentsRoot: '/tmp/Attachments',
  backfillDays: 365,
};

const DEADLINE = 10 * 60_000;
const cancels = (worker: FakeWorker): unknown[] => worker.sent.filter((m) => (m as { type: string }).type === 'cancel');

describe('BackfillClient: the progress deadline (refactoring-roadmap-2026-10 D9)', () => {
  it('only an env value BELOW the default lowers the deadline', () => {
    expect(BACKFILL_PROGRESS_DEADLINE_MS).toBe(DEADLINE);
    expect(backfillProgressDeadlineMs({})).toBe(DEADLINE);
    expect(backfillProgressDeadlineMs({ BRIEF_BACKFILL_PROGRESS_DEADLINE_MS: '20000' })).toBe(20_000);
    expect(backfillProgressDeadlineMs({ BRIEF_BACKFILL_PROGRESS_DEADLINE_MS: '99999999' })).toBe(DEADLINE);
    expect(backfillProgressDeadlineMs({ BRIEF_BACKFILL_PROGRESS_DEADLINE_MS: 'soon' })).toBe(DEADLINE);
    expect(backfillProgressDeadlineMs({ BRIEF_BACKFILL_PROGRESS_DEADLINE_MS: '5' })).toBe(DEADLINE);
  });

  it('a run that stops reporting is ended with run-stalled, cancelled in its worker, and the worker killed', async () => {
    const time = fakeClock();
    const { client, workers, current } = makeClient({ clock: time.clock, progressDeadlineMs: DEADLINE });
    const settled = client.run(IMSG).then(
      () => null,
      (error: unknown) => error,
    );
    const worker = current();
    const id = worker.idAt(0);
    // It commits one page, then goes quiet.
    time.tick(60_000);
    worker.reply({
      id,
      type: 'progress',
      source: 'imessage',
      contentSeen: 0,
      accountOutcome: { accountId: 'acct', generation: 1, state: 'committed' },
    });
    time.tick(DEADLINE - 1);
    expect(worker.killed).toBe(false);
    expect(cancels(worker)).toHaveLength(0);
    time.tick(1);
    const error = (await settled) as Error & { code?: string };
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe('run-stalled');
    expect(safeSyncError(error)).toMatchObject({ code: 'run-stalled', category: 'transient' });
    expect(worker.sent).toContainEqual({ id, type: 'cancel' });
    // Nothing else was in flight: the worker is killed at once.
    expect(worker.killed).toBe(true);
    expect(time.sweeping()).toBe(0);
    // The next run forks a fresh worker.
    const next = client.run(IMSG);
    expect(workers).toHaveLength(2);
    current().reply({ id: current().idAt(0), type: 'done', result: RESULT });
    await expect(next).resolves.toEqual(RESULT);
    // The stalled run's late reply settles nothing.
    worker.reply({ id, type: 'done', result: RESULT });
  });

  it('a run that reported progress still stalls when silent', async () => {
    const time = fakeClock();
    const { client, current } = makeClient({
      clock: time.clock,
      progressDeadlineMs: DEADLINE,
      onSourceProgress: () => {},
    });
    const settled = client.run(GMAIL).then(
      () => null,
      (error: unknown) => error,
    );
    const worker = current();
    const id = worker.idAt(0);
    time.tick(1_000);
    worker.reply({
      id,
      type: 'progress',
      source: 'unknown',
      contentSeen: 0,
      imports: [{ accountId: null, progress: { step: 'reading', read: { noun: 'messages', count: 25 } } }],
    });
    time.tick(DEADLINE);
    expect(((await settled) as { code?: string }).code).toBe('run-stalled');
  });

  it('a slow run that keeps reporting is never ended, however long it takes', async () => {
    const time = fakeClock();
    const { client, current } = makeClient({ clock: time.clock, progressDeadlineMs: DEADLINE });
    const run = client.run(GMAIL);
    const worker = current();
    const id = worker.idAt(0);
    // An hour: a committed page or a bare activity note every three minutes.
    for (let minute = 0; minute < 60; minute += 3) {
      time.tick(3 * 60_000);
      worker.reply(
        minute % 2 === 0
          ? { id, type: 'progress', source: 'unknown', contentSeen: 0 }
          : {
              id,
              type: 'progress',
              source: 'gmail',
              contentSeen: 0,
              accountOutcome: { accountId: 'account', generation: 1, state: 'committed' },
            },
      );
    }
    expect(worker.killed).toBe(false);
    expect(cancels(worker)).toHaveLength(0);
    worker.reply({ id, type: 'done', result: RESULT });
    await expect(run).resolves.toEqual(RESULT);
    expect(time.sweeping()).toBe(0);
  });

  it('four concurrent Google runs of one account all commit pages and none reaches run-stalled', async () => {
    const time = fakeClock();
    const { client, current } = makeClient({ clock: time.clock, progressDeadlineMs: 200 });
    const account = { id: 'g', key: 'me@example.com', generation: 1 };
    const google = { credentials: GMAIL.credentials, tokens: GMAIL.tokens };
    const specs = [
      GMAIL,
      { kind: 'google-calendar', sourceAccount: account, workDomains: [], ...google },
      { kind: 'google-contacts', sourceAccount: account, ...google },
      { kind: 'google-drive', sourceAccount: account, ...google },
    ] as BackfillSpec[];
    const settled: unknown[] = [];
    const runs = specs.map((spec) =>
      client.run(spec).then(
        (r) => settled.push(r),
        (e: unknown) => settled.push(e),
      ),
    );
    const worker = current();
    const ids = specs.map((_, n) => worker.idAt(n));
    // Each run commits a page every 10 ms for a second: five times the deadline.
    for (let ms = 0; ms < 1_000; ms += 10) {
      time.tick(10);
      for (const id of ids)
        worker.reply({
          id,
          type: 'progress',
          source: 'unknown',
          contentSeen: 0,
          imports: [{ accountId: null, progress: { step: 'reading', read: { noun: 'messages', count: ms } } }],
        });
    }
    expect(settled).toEqual([]);
    expect(worker.killed).toBe(false);
    for (const id of ids) worker.reply({ id, type: 'done', result: RESULT });
    await Promise.all(runs);
    expect(settled).toEqual([RESULT, RESULT, RESULT, RESULT]);
  });

  it('exempt requests are never ended for stalling, and a run waits while one holds its worker', async () => {
    const time = fakeClock();
    const { client, current } = makeClient({ clock: time.clock, progressDeadlineMs: DEADLINE });
    const deletion = client.deleteSourceData('imessage', 'acct');
    const storage = client.maintainStorage({ mode: 'routine' });
    const projection = client.projectContacts('');
    const run = client.run(IMSG);
    const worker = current();
    const deleteId = worker.idAt(0);
    const storageId = worker.idAt(1);
    const projectId = worker.idAt(2);
    const runId = worker.idAt(3);
    // Twice the deadline: the run is quiet, but a synchronous pass holds the worker's thread.
    time.tick(2 * DEADLINE);
    expect(worker.killed).toBe(false);
    expect(cancels(worker)).toHaveLength(0);
    worker.reply({ id: deleteId, type: 'source-data-deleted', result: { removed: 3 } });
    worker.reply({ id: projectId, type: 'contacts-projected', result: { status: 'current', pendingIdentifiers: 0 } });
    await expect(deletion).resolves.toEqual({ removed: 3 });
    await projection;
    time.tick(DEADLINE / 2);
    expect(worker.killed).toBe(false);
    worker.reply({
      id: storageId,
      type: 'storage-maintained',
      result: { outcome: 'skipped' } as unknown as Extract<WorkerToMain, { type: 'storage-maintained' }>['result'],
    });
    await storage;
    // The time the passes held the worker does not count: the run gets a whole deadline from here.
    time.tick(DEADLINE - 1);
    expect(worker.killed).toBe(false);
    expect(cancels(worker)).toHaveLength(0);
    worker.reply({ id: runId, type: 'done', result: RESULT });
    await expect(run).resolves.toEqual(RESULT);
  });

  it('frequent short exempt passes on the worker do not keep a stalled run alive', async () => {
    const time = fakeClock();
    const { client, current } = makeClient({ clock: time.clock, progressDeadlineMs: DEADLINE });
    const run = client.run(IMSG).then(
      () => null,
      (error: unknown) => error,
    );
    const worker = current();
    // The Contact projection runs a short pass every few seconds, as it does after an import.
    let settled: unknown = null;
    for (let elapsed = 0; elapsed < 2 * DEADLINE && settled === null; elapsed += 5_000) {
      const pass = client.projectContacts('');
      const id = (worker.sent.at(-1) as { id: number }).id;
      time.tick(50);
      worker.reply({ id, type: 'contacts-projected', result: { status: 'current', pendingIdentifiers: 0 } });
      await pass;
      time.tick(4_950);
      settled = await Promise.race([run, new Promise((r) => setTimeout(() => r(null), 0))]);
    }
    expect((settled as { code?: string } | null)?.code).toBe('run-stalled');
  });

  // Value: protects=a worker whose synchronous pass never ends (a wedged thread) is killed with every request on it, so the Contact projection and the next run get a fresh worker; fails_when=a stalled run held past the grace only retires its worker, which then never exits because the pass never settles; why_new=review P1 (refactoring-roadmap-2026-10 R5); seam=none (the client's clock option)
  it('a run held past the grace by a pass on a wedged worker ends that worker with every request on it', async () => {
    const time = fakeClock();
    const { client, workers, current } = makeClient({ clock: time.clock, progressDeadlineMs: DEADLINE });
    const projection = client.projectContacts('').then(
      () => null,
      (error: unknown) => error,
    );
    const run = client.run(IMSG).then(
      () => null,
      (error: unknown) => error,
    );
    const wedged = current();
    time.tick(DEADLINE + EXEMPT_BLOCK_GRACE_MS - 1);
    expect(cancels(wedged)).toHaveLength(0);
    expect(wedged.killed).toBe(false);
    time.tick(1);
    expect(((await run) as { code?: string }).code).toBe('run-stalled');
    // The pass that never settles is settled too, and the wedged worker is killed at once.
    expect(((await projection) as { code?: string }).code).toBe('run-stalled');
    expect(wedged.killed).toBe(true);
    expect(time.sweeping()).toBe(0);
    // The next request forks a fresh worker.
    const next = client.projectContacts('');
    expect(workers).toHaveLength(2);
    current().reply({
      id: current().idAt(0),
      type: 'contacts-projected',
      result: { status: 'current', pendingIdentifiers: 0 },
    });
    await expect(next).resolves.toMatchObject({ status: 'current' });
  });

  // Value: protects=a pass held past the grace while another run on the same worker keeps reporting does not prove a wedged thread: only the quiet run ends and the worker is retired, never killed under the healthy run; fails_when=the alive check is dropped and a healthy account's import is killed with the wedge path; why_new=review P1 fix adds the wedge path; seam=none (the client's clock option)
  it('a held run on a worker whose other run still reports is retired, not killed', async () => {
    const time = fakeClock();
    const { client, current } = makeClient({ clock: time.clock, progressDeadlineMs: DEADLINE });
    void client.maintainStorage({ mode: 'routine' }).catch(() => undefined);
    const quiet = client.run(IMSG).then(
      () => null,
      (error: unknown) => error,
    );
    const healthy = client.run(GMAIL);
    const worker = current();
    const healthyId = worker.idAt(2);
    for (let elapsed = 0; elapsed < DEADLINE + EXEMPT_BLOCK_GRACE_MS; elapsed += 60_000) {
      time.tick(60_000);
      worker.reply({ id: healthyId, type: 'progress', source: 'unknown', contentSeen: 0 });
    }
    expect(((await quiet) as { code?: string }).code).toBe('run-stalled');
    expect(worker.killed).toBe(false);
    worker.reply({ id: healthyId, type: 'done', result: RESULT });
    await expect(healthy).resolves.toEqual(RESULT);
  });

  // Value: protects=a retired worker left only with a request that never settles (a stuck chat job) is killed after the grace, so it never outlives its usefulness; fails_when=a retired worker is only killed when its last request settles; why_new=review P1 fix; seam=none (the client's clock option)
  it('a retired worker still holding a request the grace after its last run is killed with it', async () => {
    const time = fakeClock();
    const { client, current } = makeClient({ clock: time.clock, progressDeadlineMs: DEADLINE });
    const job = client
      .chatMarkRead({ action: 'cancel', jobId: 'job' }, () => {})
      .then(
        () => null,
        (error: unknown) => error,
      );
    const run = client.run(IMSG).then(
      () => null,
      (error: unknown) => error,
    );
    const old = current();
    time.tick(DEADLINE);
    expect(((await run) as { code?: string }).code).toBe('run-stalled');
    // The chat job is not a synchronous pass: the run was not held, and the worker is only retired.
    expect(old.killed).toBe(false);
    time.tick(EXEMPT_BLOCK_GRACE_MS - 1);
    expect(old.killed).toBe(false);
    time.tick(1);
    expect(old.killed).toBe(true);
    expect(((await job) as { code?: string }).code).toBe('run-stalled');
    expect(time.sweeping()).toBe(0);
  });

  it("one account's stalled run ends while another on the same worker finishes; the worker goes after it", async () => {
    const time = fakeClock();
    const { client, workers, current } = makeClient({ clock: time.clock, progressDeadlineMs: DEADLINE });
    const stalled = client.run({ ...IMSG, sourceAccount: { id: 'one', key: 'one', generation: 1 } }).then(
      () => null,
      (error: unknown) => error,
    );
    const healthy = client.run(GMAIL);
    const worker = current();
    const stalledId = worker.idAt(0);
    const healthyId = worker.idAt(1);
    for (let i = 0; i < 12; i++) {
      time.tick(60_000);
      worker.reply({ id: healthyId, type: 'progress', source: 'unknown', contentSeen: 0 });
    }
    expect(((await stalled) as { code?: string }).code).toBe('run-stalled');
    expect(worker.sent).toContainEqual({ id: stalledId, type: 'cancel' });
    // Retired, not killed: the other run is still working on it.
    expect(worker.killed).toBe(false);
    // A new run goes to a fresh worker meanwhile.
    const fresh = client.run(NOTES);
    expect(workers).toHaveLength(2);
    worker.reply({ id: healthyId, type: 'done', result: RESULT });
    await expect(healthy).resolves.toEqual(RESULT);
    expect(worker.killed).toBe(true);
    expect(current().killed).toBe(false);
    current().reply({ id: current().idAt(0), type: 'done', result: RESULT });
    await expect(fresh).resolves.toEqual(RESULT);
  });

  it('a cancel for a run on a retired worker is sent to that worker, not the current one', async () => {
    const time = fakeClock();
    const { client, current } = makeClient({ clock: time.clock, progressDeadlineMs: DEADLINE });
    void client.run(IMSG).catch(() => undefined);
    const abort = new AbortController();
    const other = client.run(GMAIL, { signal: abort.signal });
    const old = current();
    const otherId = old.idAt(1);
    time.tick(DEADLINE - 60_000);
    old.reply({ id: otherId, type: 'progress', source: 'unknown', contentSeen: 0 });
    time.tick(60_000);
    void client.run(NOTES).catch(() => undefined);
    const fresh = current();
    expect(fresh).not.toBe(old);
    abort.abort();
    await new Promise((r) => setTimeout(r, 0));
    expect(old.sent).toContainEqual({ id: otherId, type: 'cancel' });
    expect(fresh.sent).not.toContainEqual({ id: otherId, type: 'cancel' });
    old.reply({
      id: otherId,
      type: 'error',
      name: 'AbortError',
      message: 'aborted',
      category: 'cancelled',
      code: 'aborted',
      retryAfterMs: null,
      origin: { className: 'Error', frame: 'unknown' },
    });
    await expect(other).rejects.toThrow('aborted');
    expect(old.killed).toBe(true);
  });

  // Value: protects=once a wedged worker is ended, nothing of it holds off or credits a run on the fresh worker; fails_when=the sweep's or markExempt's owner check is dropped, or the wedged worker's passes stay registered, so a stalled run on the fresh worker is held for 30 more minutes; why_new=every other exempt test puts the pass and the run on the same worker; seam=none (the client's clock option)
  it("a wedged worker's passes neither hold off nor credit a run on the fresh worker", async () => {
    const time = fakeClock();
    const { client, workers, current } = makeClient({ clock: time.clock, progressDeadlineMs: DEADLINE });
    void client.maintainStorage({ mode: 'routine' }).catch(() => undefined);
    void client.projectContacts('').catch(() => undefined);
    const first = client.run(IMSG).then(
      () => null,
      (error: unknown) => error,
    );
    const old = current();
    time.tick(DEADLINE + EXEMPT_BLOCK_GRACE_MS);
    expect(((await first) as { code?: string }).code).toBe('run-stalled');
    expect(old.killed).toBe(true);
    const second = client.run(GMAIL).then(
      () => null,
      (error: unknown) => error,
    );
    expect(workers).toHaveLength(2);
    const fresh = current();
    time.tick(DEADLINE - 1);
    expect(cancels(fresh)).toHaveLength(0);
    time.tick(1);
    expect(((await second) as { code?: string }).code).toBe('run-stalled');
    expect(fresh.sent).toContainEqual({ id: fresh.idAt(0), type: 'cancel' });
  });

  // Value: protects=a Contact clustering pass holds a quiet run's stall check like the other synchronous passes, while Chat's read and draft-file jobs, which yield, do not; fails_when=markExempt is dropped from clusterContacts, or added back to the Chat jobs so a hung run waits 30 more minutes behind them; why_new=the existing exempt tests cover only deleteSourceData, maintainStorage and projectContacts; seam=none (the client's clock option)
  it('a contact-cluster pass holds off the stall check of a run on its worker', () => {
    const time = fakeClock();
    const { client, current } = makeClient({ clock: time.clock, progressDeadlineMs: DEADLINE });
    void client.clusterContacts({}).catch(() => undefined);
    void client.run(IMSG).catch(() => undefined);
    time.tick(DEADLINE + 60_000);
    expect(cancels(current())).toHaveLength(0);
    time.tick(EXEMPT_BLOCK_GRACE_MS);
    expect(cancels(current())).toHaveLength(1);
  });

  it.each([
    ['chat-mark-read', (c: BackfillClient) => c.chatMarkRead({ action: 'cancel', jobId: 'job' }, () => {})],
    ['chat-draft-files', (c: BackfillClient) => c.chatDraftFiles({ action: 'recover' }, '/owned/private')],
  ] as const)('a %s job does not hold off the stall check of a run on its worker', (_kind, start) => {
    const time = fakeClock();
    const { client, current } = makeClient({ clock: time.clock, progressDeadlineMs: DEADLINE });
    void (start(client) as Promise<unknown>).catch(() => undefined);
    void client.run(IMSG).catch(() => undefined);
    time.tick(DEADLINE - 1);
    expect(cancels(current())).toHaveLength(0);
    time.tick(1);
    expect(cancels(current())).toHaveLength(1);
  });
});

describe('holdGmailReads (D10)', () => {
  const holds = (w: FakeWorker): unknown[] => w.sent.filter((m) => (m as { type?: string }).type === 'gmail-read-hold');

  it('sends the hold to the current worker, fire-and-forget, and forks none for it', () => {
    const wall = 1_000_000;
    const { client, workers, current } = makeClient({ wallNow: () => wall });
    client.holdGmailReads('account', wall + 60_000);
    expect(workers).toHaveLength(0);
    void client.run(NOTES).catch(() => {});
    const worker = current();
    client.holdGmailReads('account', 0);
    expect(holds(worker)).toEqual([
      { type: 'gmail-read-hold', accountKey: 'account', untilMs: 1_060_000 },
      { type: 'gmail-read-hold', accountKey: 'account', untilMs: 0 },
    ]);
  });

  it('a newly forked worker gets every unexpired hold before its first request', () => {
    let wall = 1_000_000;
    const { client, workers, current } = makeClient({ wallNow: () => wall });
    client.holdGmailReads('a', wall + 60_000);
    client.holdGmailReads('b', wall + 10_000);
    client.holdGmailReads('c', wall + 60_000);
    client.holdGmailReads('c', 0); // lifted: not re-sent
    wall += 20_000; // b's lease lapsed
    void client.run(GMAIL).catch(() => {});
    const first = current();
    expect(first.sent[0]).toEqual({ type: 'gmail-read-hold', accountKey: 'a', untilMs: 1_060_000 });
    expect((first.sent[1] as { type: string }).type).toBe('backfill');
    expect(holds(first)).toHaveLength(1);
    // The worker exits; the next request forks a fresh one, which gets the hold again.
    first.exit(1);
    void client.run(GMAIL).catch(() => {});
    expect(workers).toHaveLength(2);
    expect(holds(current())).toEqual([{ type: 'gmail-read-hold', accountKey: 'a', untilMs: 1_060_000 }]);
    wall += 60_000; // a lapsed too
    current().exit(1);
    void client.run(GMAIL).catch(() => {});
    expect(holds(current())).toEqual([]);
  });
});

it('round-trips only exact allowlisted Gmail failure facts through the worker boundary', async () => {
  const { client, current } = makeClient();
  const pending = client.run(GMAIL);
  const diagnostic = {
    status: 503,
    exitCode: 8,
    operation: 'getProfile' as const,
    reason: 'server-error' as const,
    attempts: 6,
    retryAfterMs: 60000,
  };
  current().reply({
    id: current().idAt(0),
    type: 'error',
    ...safeSyncError(
      Object.assign(new Error('Bearer sentinel-private'), { name: 'GmailTransientError', gmailDiagnostic: diagnostic }),
    ),
    gmailDiagnostic: { ...diagnostic, body: 'sentinel-private' } as typeof diagnostic,
  });
  const error = await pending.catch((e: unknown) => e);
  expect(safeSyncError(error)).toMatchObject({ code: 'gmail-unavailable', gmailDiagnostic: diagnostic });
  expect(describeSyncError(error)).toContain('"status":503');
  expect(describeSyncError(error)).toContain('"operation":"getProfile"');
  expect(JSON.stringify(error)).not.toContain('sentinel-private');
});
