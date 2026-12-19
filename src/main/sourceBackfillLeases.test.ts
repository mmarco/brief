/**
 * Main's side of the worker's page leases (add-browser-session-sources D1, task 2.1): the backfill client grants
 * a lease that the worker asks for from main's one lease owner, and releases every lease of a worker that exits.
 */
import { describe, expect, it } from 'vitest';
import type { BrowserAccountKey } from '../shared/web/browserSession';
import type { PageLease } from './browser-session/leases';
import { AccountNotUsableError } from './browser-session/leases';
import { runAsBrowserCheck } from './browser-session/checkRuns';
import { BackfillClient, type WorkerHandle } from './workers/backfill-client';
import type { BackfillSpec, MainLeaseMessage, WorkerLeaseMessage } from './workers/backfill-protocol';
import { PROVIDER_ORIGINS } from '../shared/node/browser-session/providerOrigins';
import { createWorkerLeaseBroker, type BrowserLeaseSource } from './sourceBackfillLeases';

const GOOGLE: BrowserAccountKey = { provider: 'google', accountKey: 'me@example.test' };
const SLACK: BrowserAccountKey = { provider: 'slack', accountKey: 'T0001' };
const ENDPOINT = 'ws://127.0.0.1:7/devtools/browser/main';
/** A run the fake worker never answers: it only holds the worker open while it asks for leases. */
const RUN: BackfillSpec = {
  kind: 'apple-contacts',
  sourceModel: { accountId: 'acct', generation: 1 },
  browser: {
    endpoint: ENDPOINT,
    account: { provider: 'apple', accountKey: 'me@icloud.example' },
    origins: PROVIDER_ORIGINS.apple,
  },
};

/** A fake worker with any number of listeners, as Electron's utility process has. */
class FakeWorker implements WorkerHandle {
  readonly sent: unknown[] = [];
  private readonly messageListeners: Array<(m: unknown) => void> = [];
  private readonly exitListeners: Array<(c: number) => void> = [];
  postMessage(msg: unknown): void {
    this.sent.push(msg);
  }
  on(event: 'message' | 'exit', cb: (arg: never) => void): void {
    if (event === 'message') this.messageListeners.push(cb as (m: unknown) => void);
    else this.exitListeners.push(cb as (c: number) => void);
  }
  kill(): boolean {
    return true;
  }
  emit(msg: WorkerLeaseMessage): void {
    for (const listener of this.messageListeners) listener(structuredClone(msg));
  }
  exit(code: number): void {
    for (const listener of this.exitListeners) listener(code);
  }
  leaseReplies(): MainLeaseMessage[] {
    return this.sent.filter(
      (m): m is MainLeaseMessage =>
        typeof m === 'object' &&
        m !== null &&
        'type' in m &&
        (m.type === 'browser-lease-grant' || m.type === 'browser-lease-denied'),
    );
  }
}

/** A lease source that grants at once, or holds a grant until the test lets it go. */
function fakeLeases(o: { usable?: (account: BrowserAccountKey) => boolean } = {}) {
  const held = new Set<string>();
  const released: string[] = [];
  const aborted: string[] = [];
  /** The purpose of each lease request, in order. */
  const purposes: Array<string | undefined> = [];
  /** The yield callback of each granted lease, by lease id. */
  const yields = new Map<string, () => void>();
  let next = 1;
  const source: BrowserLeaseSource = {
    leases: {
      acquire: (account, signal, lease) =>
        new Promise<PageLease>((resolve, reject) => {
          purposes.push(lease?.purpose);
          if (o.usable && !o.usable(account)) return reject(new AccountNotUsableError(account));
          const leaseId = `L${next++}`;
          if (signal.aborted) {
            aborted.push(leaseId);
            return reject(new DOMException('aborted', 'AbortError'));
          }
          signal.addEventListener('abort', () => aborted.push(leaseId), { once: true });
          held.add(leaseId);
          if (lease?.onYield) yields.set(leaseId, lease.onYield);
          resolve({
            leaseId,
            targetId: `target-${account.provider}`,
            release: () => {
              if (!held.delete(leaseId)) return;
              released.push(leaseId);
            },
          });
        }),
    },
    runtime: { endpoint: () => ENDPOINT },
  };
  return { source, held, released, aborted, yields, purposes };
}

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('the worker lease broker', () => {
  it('grants a lease with its page target and the running endpoint, and releases it on request', async () => {
    const leases = fakeLeases();
    const broker = createWorkerLeaseBroker(() => leases.source);
    const worker = new FakeWorker();
    broker.receive({ type: 'browser-lease-request', requestId: 'r1', account: GOOGLE, feature: 'gmail.sync' }, worker);
    await flush();
    expect(worker.leaseReplies()).toEqual([
      { type: 'browser-lease-grant', requestId: 'r1', targetId: 'target-google', endpoint: ENDPOINT },
    ]);
    expect(leases.held.size).toBe(1);
    broker.receive({ type: 'browser-lease-release', requestId: 'r1' }, worker);
    expect(leases.released).toEqual(['L1']);
  });

  it('asks the worker to yield a granted lease when main asks it to (D3)', async () => {
    const leases = fakeLeases();
    const broker = createWorkerLeaseBroker(() => leases.source);
    const worker = new FakeWorker();
    broker.receive({ type: 'browser-lease-request', requestId: 'r1', account: GOOGLE, feature: 'gmail.sync' }, worker);
    await flush();
    leases.yields.get('L1')!();
    expect(worker.sent.at(-1)).toEqual({ type: 'browser-lease-yield', requestId: 'r1' });
    // A sign-in that waits is told with its reason, also after the first ask.
    (leases.yields.get('L1') as (why?: 'sign-in') => void)('sign-in');
    expect(worker.sent.at(-1)).toEqual({ type: 'browser-lease-yield', requestId: 'r1', signIn: true });
    // After the release, a late yield says nothing.
    broker.receive({ type: 'browser-lease-release', requestId: 'r1' }, worker);
    const sent = worker.sent.length;
    leases.yields.get('L1')!();
    expect(worker.sent.length).toBe(sent);
  });

  // Value: protects=writes stay refused while an account needs an update (D7); fails_when=a worker gets a check lease
  // for an account whose recovery check does not run; why_new=2026-12-08 D7 recovery check; seam=createWorkerLeaseBroker
  it('asks for a check lease only for an account whose recovery check runs now (D7)', async () => {
    const leases = fakeLeases();
    const broker = createWorkerLeaseBroker(() => leases.source);
    const worker = new FakeWorker();
    broker.receive(
      { type: 'browser-lease-request', requestId: 'r1', account: GOOGLE, feature: 'gmail.sync', purpose: 'check' },
      worker,
    );
    await flush();
    await runAsBrowserCheck('gmail-acct', GOOGLE, async () => {
      broker.receive(
        { type: 'browser-lease-request', requestId: 'r2', account: GOOGLE, feature: 'gmail.sync', purpose: 'check' },
        worker,
      );
      broker.receive(
        { type: 'browser-lease-request', requestId: 'r3', account: GOOGLE, feature: 'gmail.sync' },
        worker,
      );
      broker.receive(
        { type: 'browser-lease-request', requestId: 'r4', account: SLACK, feature: 'slack.history', purpose: 'check' },
        worker,
      );
      await flush();
    });
    expect(leases.purposes).toEqual([undefined, 'check', undefined, undefined]);
  });

  it('denies an account that is not usable', async () => {
    const leases = fakeLeases({ usable: (account) => account.provider !== 'slack' });
    const broker = createWorkerLeaseBroker(() => leases.source);
    const worker = new FakeWorker();
    broker.receive(
      { type: 'browser-lease-request', requestId: 'r1', account: SLACK, feature: 'slack.history' },
      worker,
    );
    await flush();
    expect(worker.leaseReplies()).toEqual([{ type: 'browser-lease-denied', requestId: 'r1', reason: 'not-usable' }]);
  });

  it('denies every request when the browser session cannot start, for example without Chrome', async () => {
    const broker = createWorkerLeaseBroker(() => {
      throw new Error('Google Chrome is necessary for this source (not-installed)');
    });
    const worker = new FakeWorker();
    broker.receive({ type: 'browser-lease-request', requestId: 'r1', account: GOOGLE, feature: 'gmail.sync' }, worker);
    await flush();
    expect(worker.leaseReplies()).toEqual([{ type: 'browser-lease-denied', requestId: 'r1', reason: 'not-usable' }]);
  });

  it('ignores a message that is not a lease message', async () => {
    const leases = fakeLeases();
    const broker = createWorkerLeaseBroker(() => leases.source);
    const worker = new FakeWorker();
    broker.receive({ type: 'browser-lease-request', requestId: 7, account: GOOGLE, feature: 'gmail.sync' }, worker);
    broker.receive({ type: 'gmail-read-hold' }, worker);
    broker.receive(null, worker);
    await flush();
    expect(worker.sent).toEqual([]);
  });

  it('releases every lease of a worker that exits, and only that worker’s', async () => {
    const leases = fakeLeases();
    const broker = createWorkerLeaseBroker(() => leases.source);
    const first = new FakeWorker();
    const second = new FakeWorker();
    broker.receive({ type: 'browser-lease-request', requestId: 'a', account: GOOGLE, feature: 'gmail.sync' }, first);
    broker.receive({ type: 'browser-lease-request', requestId: 'b', account: SLACK, feature: 'slack.history' }, first);
    broker.receive({ type: 'browser-lease-request', requestId: 'c', account: GOOGLE, feature: 'gmail.sync' }, second);
    await flush();
    expect(leases.held.size).toBe(3);
    broker.releaseOwner(first);
    expect(leases.released.sort()).toEqual(['L1', 'L2']);
    expect(leases.held.size).toBe(1);
  });
});

describe('the backfill client with browser leases', () => {
  function makeClient(source: () => BrowserLeaseSource) {
    const workers: FakeWorker[] = [];
    const client = new BackfillClient({
      workerPath: '/build/backfill-worker.js',
      paths: { dbPath: '/tmp/brief.db', stateDir: '/tmp/state' },
      fork: () => {
        const worker = new FakeWorker();
        workers.push(worker);
        return worker;
      },
      browserLeases: source,
    });
    return { client, workers };
  }

  it('answers the lease request of its worker and releases the leases of a worker that exits', async () => {
    const leases = fakeLeases();
    const { client, workers } = makeClient(() => leases.source);
    const run = client.run(RUN);
    run.catch(() => undefined);
    const worker = workers[0]!;
    worker.emit({ type: 'browser-lease-request', requestId: 'r1', account: GOOGLE, feature: 'gmail.sync' });
    worker.emit({ type: 'browser-lease-request', requestId: 'r2', account: SLACK, feature: 'slack.history' });
    await flush();
    expect(worker.leaseReplies().map((m) => m.type)).toEqual(['browser-lease-grant', 'browser-lease-grant']);
    expect(leases.held.size).toBe(2);

    worker.exit(1);
    await expect(run).rejects.toThrow(/exited/);
    expect(leases.held.size).toBe(0);
    expect(leases.released.sort()).toEqual(['L1', 'L2']);
  });

  it('aborts a request that still waits when its worker exits', async () => {
    let grant: ((lease: PageLease) => void) | null = null;
    const aborted: string[] = [];
    const source: BrowserLeaseSource = {
      leases: {
        acquire: (_account, signal) =>
          new Promise<PageLease>((resolve, reject) => {
            grant = resolve;
            signal.addEventListener('abort', () => {
              aborted.push('r1');
              reject(new DOMException('aborted', 'AbortError'));
            });
          }),
      },
      runtime: { endpoint: () => ENDPOINT },
    };
    const { client, workers } = makeClient(() => source);
    client.run(RUN).catch(() => undefined);
    const worker = workers[0]!;
    worker.emit({ type: 'browser-lease-request', requestId: 'r1', account: GOOGLE, feature: 'gmail.sync' });
    await flush();
    expect(grant).not.toBeNull();
    worker.exit(1);
    await flush();
    expect(aborted).toEqual(['r1']);
    expect(worker.leaseReplies()).toEqual([]);
  });
});
