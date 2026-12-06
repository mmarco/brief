/**
 * UtilityClient — forking, multiplexing, crash rejection, disposal.
 *
 * `utilityProcess.fork` needs a live Electron main process, so the fork is
 * injected. The fake's `kill()` does NOT exit by itself: a real process exits
 * asynchronously, some time after the signal, and the ownership bug these
 * tests pin down only appears when that exit lands AFTER a replacement worker
 * has been forked. Tests fire `exit()` exactly when the scenario needs it.
 */

import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { UtilityClient, type ForkOptions, type Settlement, type WorkerHandle } from './utility-client.js';

type Msg =
  | { id: number; type: 'ok'; value: string }
  | { id: number; type: 'fail'; message: string }
  | { id: number; type: 'note'; text: string };

class FakeWorker implements WorkerHandle {
  readonly sent: unknown[] = [];
  killed = false;
  readonly forkOptions: ForkOptions;
  private onMessage: ((m: unknown) => void) | undefined;
  private onExit: ((c: number) => void) | undefined;

  constructor(forkOptions: ForkOptions) {
    this.forkOptions = forkOptions;
  }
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
  reply(msg: Msg): void {
    this.onMessage?.(msg);
  }
  exit(code: number): void {
    this.onExit?.(code);
  }
  idAt(n: number): number {
    return (this.sent[n] as { id: number }).id;
  }
}

function makeClient(over?: { env?: () => Record<string, string> }) {
  const workers: FakeWorker[] = [];
  const notes: string[] = [];
  const route = (msg: Msg): Settlement | null => {
    switch (msg.type) {
      case 'ok':
        return { id: msg.id, value: msg.value };
      case 'fail':
        return { id: msg.id, error: new Error(msg.message) };
      case 'note':
        notes.push(msg.text);
        return null;
    }
  };
  const client = new UtilityClient<Msg>({
    workerPath: '/build/test-worker.js',
    serviceName: 'brief-test',
    label: 'test',
    fork: (_path, options) => {
      const w = new FakeWorker(options);
      workers.push(w);
      return w;
    },
    route,
    ...(over?.env ? { env: over.env } : {}),
  });
  const send = (tag: string) => client.request<string>((id) => ({ id, tag }));
  return {
    client,
    send,
    workers,
    notes,
    current: (): FakeWorker => workers[workers.length - 1]!,
  };
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('UtilityClient', () => {
  it('forks once and reuses the worker across requests', async () => {
    const { send, workers, current } = makeClient();
    const a = send('a');
    const b = send('b');
    expect(workers).toHaveLength(1);

    current().reply({ id: a.id, type: 'ok', value: 'A' });
    current().reply({ id: b.id, type: 'ok', value: 'B' });
    await expect(a.result).resolves.toBe('A');
    await expect(b.result).resolves.toBe('B');
  });

  it('sends the built message carrying the request id', () => {
    const { send, current } = makeClient();
    const { id, result } = send('hello');
    void result.catch(() => undefined);
    expect(current().sent[0]).toEqual({ id, tag: 'hello' });
  });

  it('routes replies to the right request when they arrive out of order', async () => {
    const { send, current } = makeClient();
    const first = send('first');
    const second = send('second');

    current().reply({ id: second.id, type: 'ok', value: 'two' });
    current().reply({ id: first.id, type: 'ok', value: 'one' });

    await expect(second.result).resolves.toBe('two');
    await expect(first.result).resolves.toBe('one');
  });

  it('cancels only one pending request and ignores its late reply', async () => {
    const { send, current, client } = makeClient();
    const first = send('first'),
      second = send('second');
    client.cancel(first.id, new Error('cancelled'));
    current().reply({ id: first.id, type: 'ok', value: 'late' });
    current().reply({ id: second.id, type: 'ok', value: 'second' });
    await expect(first.result).rejects.toThrow('cancelled');
    await expect(second.result).resolves.toBe('second');
    expect(current().killed).toBe(false);
  });

  it('rejects with the error the route produces', async () => {
    const { send, current } = makeClient();
    const p = send('x');
    current().reply({ id: p.id, type: 'fail', message: 'Reconnect needed' });
    await expect(p.result).rejects.toThrow('Reconnect needed');
  });

  it('a side-channel message settles nothing', async () => {
    const { send, notes, current } = makeClient();
    const p = send('x');
    current().reply({ id: p.id, type: 'note', text: 'halfway' });

    expect(notes).toEqual(['halfway']);
    let settled = false;
    void p.result.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await flush();
    expect(settled).toBe(false);

    current().reply({ id: p.id, type: 'ok', value: 'done' });
    await expect(p.result).resolves.toBe('done');
  });

  it('ignores a reply for an unknown id instead of throwing', () => {
    const { send, current } = makeClient();
    void send('x').result.catch(() => undefined);
    expect(() => current().reply({ id: 9999, type: 'ok', value: 'stray' })).not.toThrow();
  });

  it('passes the service name and the env to fork, evaluating env at each fork', async () => {
    let n = 0;
    const { send, workers, current } = makeClient({
      env: () => ({ GGML_METAL_NO_RESIDENCY: '1', FORK: String(++n) }),
    });
    const a = send('a');
    expect(current().forkOptions).toEqual({
      serviceName: 'brief-test',
      env: { GGML_METAL_NO_RESIDENCY: '1', FORK: '1' },
    });

    current().exit(1);
    await expect(a.result).rejects.toThrow();
    void send('b').result.catch(() => undefined);
    expect(workers).toHaveLength(2);
    expect(current().forkOptions.env).toEqual({ GGML_METAL_NO_RESIDENCY: '1', FORK: '2' });
  });

  it('omits env entirely when none is configured, so the child inherits process.env', () => {
    const { send, current } = makeClient();
    void send('a').result.catch(() => undefined);
    expect(current().forkOptions).toEqual({ serviceName: 'brief-test' });
  });

  // ── crash recovery ──────────────────────────────────────────────────────

  it('rejects every in-flight request when the worker dies', async () => {
    const { send, current } = makeClient();
    const a = send('a');
    const b = send('b');
    current().exit(134); // SIGABRT — a native crash
    await expect(a.result).rejects.toThrow(/test worker exited \(code 134\)/);
    await expect(b.result).rejects.toThrow(/exited \(code 134\)/);
  });

  it('re-forks a fresh worker after a crash', async () => {
    const { send, workers, current } = makeClient();
    const dead = send('dead');
    current().exit(1);
    await expect(dead.result).rejects.toThrow();

    const revived = send('revived');
    expect(workers).toHaveLength(2);
    current().reply({ id: revived.id, type: 'ok', value: 'alive' });
    await expect(revived.result).resolves.toBe('alive');
  });

  it('post() reaches the current worker and never forks one', () => {
    const { client, send, workers, current } = makeClient();
    client.post({ type: 'cancel', id: 1 });
    expect(workers).toHaveLength(0);

    void send('a').result.catch(() => undefined);
    client.post({ type: 'cancel', id: 1 });
    expect(current().sent[1]).toEqual({ type: 'cancel', id: 1 });
  });

  // ── disposal and the stale-exit race ───────────────────────────────────

  it('dispose() with no worker resolves immediately', async () => {
    const { client } = makeClient();
    await expect(client.dispose()).resolves.toBeUndefined();
  });

  it('settles all timed-out child requests before a replacement can receive work', async () => {
    const { client, send, current, workers } = makeClient();
    const first = send('first'),
      second = send('second'),
      old = current();
    const exited = client.terminateAndSettle(new Error('worker-timeout'));
    await expect(first.result).rejects.toThrow('worker-timeout');
    await expect(second.result).rejects.toThrow('worker-timeout');
    expect(old.killed).toBe(true);
    const fresh = send('fresh');
    expect(workers).toHaveLength(2);
    old.reply({ id: first.id, type: 'ok', value: 'stale' });
    old.exit(143);
    await exited;
    current().reply({ id: fresh.id, type: 'ok', value: 'new' });
    await expect(fresh.result).resolves.toBe('new');
  });

  it('dispose() kills the worker and resolves only after it has exited', async () => {
    const { client, send, current } = makeClient();
    void send('a').result.catch(() => undefined);
    const first = current();

    let resolved = false;
    const disposed = client.dispose().then(() => {
      resolved = true;
    });
    expect(first.killed).toBe(true);
    await flush();
    expect(resolved).toBe(false);

    first.exit(0);
    await disposed;
    expect(resolved).toBe(true);
  });

  it('a disposed worker rejects its own in-flight requests when it exits', async () => {
    const { client, send, current } = makeClient();
    const inflight = send('in-flight');
    const first = current();
    const disposed = client.dispose();
    first.exit(143);
    await expect(inflight.result).rejects.toThrow(/exited \(code 143\)/);
    await disposed;
  });

  it('the next request after dispose() forks a new worker without waiting for the exit', async () => {
    const { client, send, workers, current } = makeClient();
    void send('a').result.catch(() => undefined);
    const disposed = client.dispose();

    const p = send('b');
    expect(workers).toHaveLength(2);
    current().reply({ id: p.id, type: 'ok', value: 'fresh' });
    await expect(p.result).resolves.toBe('fresh');

    workers[0]!.exit(0);
    await disposed;
  });

  it("a LATE exit from a disposed worker neither rejects the replacement's requests nor orphans it", async () => {
    // Clear index: kill worker A, then a search forks worker B, and only
    // then does A's exit event arrive. Before the fix that exit rejected B's
    // request and nulled the pointer, so the next call forked a THIRD
    // process while B kept running with the index open.
    const { client, send, workers } = makeClient();
    void send('on A').result.catch(() => undefined);
    const a = workers[0]!;
    const disposed = client.dispose();

    const onB = send('on B');
    const b = workers[1]!;
    a.exit(0);
    await disposed;
    await flush();

    b.reply({ id: onB.id, type: 'ok', value: 'B answered' });
    await expect(onB.result).resolves.toBe('B answered');

    const again = send('still B');
    expect(workers).toHaveLength(2);
    expect(b.sent).toContainEqual({ id: again.id, tag: 'still B' });
    b.reply({ id: again.id, type: 'ok', value: 'reused' });
    await expect(again.result).resolves.toBe('reused');
  });

  it("a disposed worker's reply cannot settle a request owned by its replacement", async () => {
    const { client, send, workers, notes } = makeClient();
    void send('on A').result.catch(() => undefined);
    const a = workers[0]!;
    void client.dispose();

    const onB = send('on B');
    const b = workers[1]!;
    a.reply({ id: onB.id, type: 'ok', value: 'forged by A' });
    a.reply({ id: onB.id, type: 'note', text: 'stale progress or credential' });
    expect(notes).toEqual([]);

    b.reply({ id: onB.id, type: 'ok', value: 'from B' });
    await expect(onB.result).resolves.toBe('from B');
  });

  it('a request whose postMessage throws rejects with that error instead of waiting forever', async () => {
    const { send, current } = makeClient();
    void send('warm').result.catch(() => undefined);
    const w = current();
    w.postMessage = () => {
      throw new Error('channel closed');
    };

    const broken = send('broken');
    await expect(broken.result).rejects.toThrow('channel closed');

    // Nothing of it is left to settle: the worker's exit rejects only 'warm'.
    w.exit(1);
    await flush();
    const next = send('next');
    current().reply({ id: next.id, type: 'ok', value: 'after' });
    await expect(next.result).resolves.toBe('after');
  });
});

describe('UtilityClient — retiring a worker (refactoring-roadmap-2026-10 D9)', () => {
  it('ownerOf and postToOwner name the worker a pending request runs on, and nothing once it settled', async () => {
    const { client, send, current } = makeClient();
    const a = send('a');
    const worker = current();
    expect(client.ownerOf(a.id)).toBe(worker);
    expect(client.postToOwner(a.id, { id: a.id, type: 'cancel' })).toBe(true);
    expect(worker.sent.at(-1)).toEqual({ id: a.id, type: 'cancel' });
    worker.reply({ id: a.id, type: 'ok', value: 'A' });
    await a.result;
    expect(client.ownerOf(a.id)).toBeUndefined();
    expect(client.postToOwner(a.id, { id: a.id, type: 'cancel' })).toBe(false);
    expect(worker.sent).toHaveLength(2);
  });

  it('a retired worker with nothing in flight is killed at once, and the next request forks', () => {
    const { client, send, workers, current } = makeClient();
    const a = send('a');
    const old = current();
    client.cancel(a.id, new Error('stalled'));
    void a.result.catch(() => undefined);
    client.retire(old);
    expect(old.killed).toBe(true);
    void send('b').result.catch(() => undefined);
    expect(workers).toHaveLength(2);
    expect(current()).not.toBe(old);
  });

  it('a retired worker finishes its other requests, then is killed; new requests go to a fresh worker', async () => {
    const { client, send, workers, current } = makeClient();
    const stalled = send('stalled');
    const other = send('other');
    const old = current();
    client.cancel(stalled.id, new Error('stalled'));
    await expect(stalled.result).rejects.toThrow('stalled');
    client.retire(old);
    expect(old.killed).toBe(false);

    const fresh = send('fresh');
    expect(workers).toHaveLength(2);
    // A cancel for a request on the retired worker still reaches it.
    expect(client.postToOwner(other.id, { id: other.id, type: 'cancel' })).toBe(true);
    expect(old.sent.at(-1)).toEqual({ id: other.id, type: 'cancel' });

    old.reply({ id: other.id, type: 'ok', value: 'done' });
    await expect(other.result).resolves.toBe('done');
    expect(old.killed).toBe(true);
    expect(current().killed).toBe(false);
    current().reply({ id: fresh.id, type: 'ok', value: 'new' });
    await expect(fresh.result).resolves.toBe('new');
    // The retired worker's exit settles nothing of the fresh one's.
    old.exit(143);
    const later = send('later');
    expect(workers).toHaveLength(2);
    current().reply({ id: later.id, type: 'ok', value: 'still' });
    await expect(later.result).resolves.toBe('still');
  });

  // Value: protects=a cancel sent to a worker whose channel is closing never throws in main's sweep timer (an uncaught main-process exception); fails_when=postToOwner lets postMessage's throw escape; why_new=R5 adversarial review; seam=none
  // D10: a compose hold must reach a run still finishing on a retired worker, and never fork one.
  it('broadcast reaches the current worker and a retiring one still finishing, skips a killed one, and forks none', async () => {
    const { client, send, workers, current } = makeClient();
    client.broadcast({ type: 'hold' });
    expect(workers).toHaveLength(0);
    const running = send('running');
    const old = current();
    client.retire(old);
    void send('fresh');
    const fresh = current();
    expect(fresh).not.toBe(old);
    client.broadcast({ type: 'hold' });
    expect(old.sent.at(-1)).toEqual({ type: 'hold' });
    expect(fresh.sent.at(-1)).toEqual({ type: 'hold' });
    old.reply({ id: running.id, type: 'ok', value: 'done' });
    await running.result;
    expect(old.killed).toBe(true);
    const before = old.sent.length;
    client.broadcast({ type: 'hold' });
    expect(old.sent).toHaveLength(before);
    expect(workers).toHaveLength(2);
  });

  it('onFork runs with each new worker before its first request', () => {
    const forked: unknown[][] = [];
    const workers: FakeWorker[] = [];
    const client = new UtilityClient<Msg>({
      workerPath: '/build/test-worker.js',
      serviceName: 'brief-test',
      label: 'test',
      fork: (_path, options) => {
        const w = new FakeWorker(options);
        workers.push(w);
        return w;
      },
      route: () => null,
      onFork: (child) => {
        // Nothing was posted to the child yet.
        forked.push([...(child as FakeWorker).sent]);
        child.postMessage({ type: 'first' });
      },
    });
    void client.request((id) => ({ id, tag: 'a' })).result.catch(() => undefined);
    expect(forked).toEqual([[]]);
    expect(workers[0]?.sent[0]).toEqual({ type: 'first' });
    expect((workers[0]?.sent[1] as { tag: string }).tag).toBe('a');
  });

  it('postToOwner returns false instead of throwing when the worker channel is closing', () => {
    const { client, send, current } = makeClient();
    const a = send('a');
    void a.result.catch(() => undefined);
    current().postMessage = () => {
      throw new Error('channel closed');
    };
    expect(client.postToOwner(a.id, { id: a.id, type: 'cancel' })).toBe(false);
  });

  it('retiring a worker twice kills it once', () => {
    const { client, send, current } = makeClient();
    const a = send('a');
    void a.result.catch(() => undefined);
    const old = current();
    let kills = 0;
    const kill = old.kill.bind(old);
    old.kill = () => {
      kills++;
      return kill();
    };
    client.cancel(a.id, new Error('stalled'));
    client.retire(old);
    client.retire(old);
    expect(kills).toBe(1);
  });

  // Value: protects=a wedged worker can be ended with every request it holds, current or retired, while the fresh worker's requests stay; fails_when=terminateOwner leaves a pending request unsettled or touches another worker's; why_new=review P1 fix (R5); seam=none
  it("terminateOwner settles only that worker's requests, kills it, and the next request forks", async () => {
    const { client, send, workers, current } = makeClient();
    const a = send('a');
    const b = send('b');
    const old = current();
    client.retire(old);
    const fresh = send('fresh');
    expect(client.pendingCount(old)).toBe(2);
    const exited = client.terminateOwner(old, new Error('wedged'));
    await expect(a.result).rejects.toThrow('wedged');
    await expect(b.result).rejects.toThrow('wedged');
    expect(old.killed).toBe(true);
    expect(client.pendingCount(old)).toBe(0);
    old.exit(9);
    await exited;
    expect(workers).toHaveLength(2);
    current().reply({ id: fresh.id, type: 'ok', value: 'new' });
    await expect(fresh.result).resolves.toBe('new');
  });

  it('dispose() also kills a retired worker still finishing, and waits for both exits', async () => {
    const { client, send, current } = makeClient();
    const other = send('other');
    void other.result.catch(() => undefined);
    const old = current();
    client.retire(old);
    void send('fresh').result.catch(() => undefined);
    const fresh = current();
    let done = false;
    const disposed = client.dispose().then(() => {
      done = true;
    });
    expect(old.killed).toBe(true);
    expect(fresh.killed).toBe(true);
    old.exit(0);
    await flush();
    expect(done).toBe(false);
    fresh.exit(0);
    await disposed;
    await expect(other.result).rejects.toThrow(/exited/);
  });
});

describe("UtilityClient — worker output reaches main's console (log-failure-origins D4)", () => {
  function clientWithStreams(streams: boolean) {
    const out = new PassThrough();
    const err = new PassThrough();
    const workers: FakeWorker[] = [];
    const client = new UtilityClient<Msg>({
      workerPath: '/build/test-worker.js',
      serviceName: 'brief-test',
      label: 'test',
      fork: (_path, options) => {
        const w = Object.assign(new FakeWorker(options), streams ? { stdout: out, stderr: err } : {});
        workers.push(w);
        return w;
      },
      route: (msg) => (msg.type === 'ok' ? { id: msg.id, value: msg.value } : null),
    });
    return { client, out, err, workers };
  }

  it('relabels each stdout and stderr line, and cuts a long line to 500 characters', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const { client, out, err } = clientWithStreams(true);
      void client.request<string>((id) => ({ id })).result.catch(() => undefined);
      err.write('first problem\nsecond ');
      err.write('problem\n');
      out.write('progress 3/9\n');
      out.write(`${'x'.repeat(2_000)}\n`);
      err.end('last words before exit');
      await flush();
      expect(error.mock.calls.map((c) => c[0])).toEqual([
        '[test:err] first problem',
        '[test:err] second problem',
        '[test:err] last words before exit',
      ]);
      const lines = log.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith('[test:out]'));
      expect(lines[0]).toBe('[test:out] progress 3/9');
      expect(lines[1]).toBe(`[test:out] ${'x'.repeat(500)}`);
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  });

  it('splits on newline only, so U+2028 inside a line does not split it', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const { client, out } = clientWithStreams(true);
      void client.request<string>((id) => ({ id })).result.catch(() => undefined);
      out.write('a\u2028b\n');
      await flush();
      expect(log.mock.calls.map((c) => c[0])).toContain('[test:out] a\u2028b');
    } finally {
      log.mockRestore();
    }
  });

  // complete-uat-ws10-navigation-recovery task 3.2: `ps` shows the same command
  // line for every Node utility process, so the OS-signal UAT controls find a
  // lane's pid in main.log. The line carries the label and the pid only.
  it('a fork logs "[<label>] pid <n>" once and nothing else', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const spawned: Array<() => void> = [];
      const workers: Array<FakeWorker & { pid: number | undefined }> = [];
      const client = new UtilityClient<Msg>({
        workerPath: '/build/test-worker.js',
        serviceName: 'brief-test',
        label: 'reader-foreground',
        fork: (_path, options) => {
          // Electron sets `pid` only once the process has spawned.
          const w = Object.assign(new FakeWorker(options), {
            pid: undefined as number | undefined,
            once(event: 'spawn', cb: () => void) {
              if (event === 'spawn') spawned.push(cb);
            },
          });
          workers.push(w);
          return w;
        },
        route: (msg) => (msg.type === 'ok' ? { id: msg.id, value: msg.value } : null),
      });
      const spawn = (worker: { pid: number | undefined }, pid: number) => {
        worker.pid = pid;
        for (const cb of spawned.splice(0)) cb();
      };
      const pidLines = () => log.mock.calls.map((c) => String(c[0])).filter((l) => / pid /.test(l));
      const r1 = client.request<string>((id) => ({ id }));
      expect(pidLines()).toEqual([]);
      spawn(workers[0]!, 4242);
      const r2 = client.request<string>((id) => ({ id }));
      workers[0]!.reply({ id: r1.id, type: 'ok', value: 'a' });
      workers[0]!.reply({ id: r2.id, type: 'ok', value: 'b' });
      await Promise.all([r1.result, r2.result]);
      expect(pidLines()).toEqual(['[reader-foreground] pid 4242']);

      // A refork logs its own pid once.
      workers[0]!.exit(1);
      void client.request<string>((id) => ({ id })).result.catch(() => undefined);
      spawn(workers[1]!, 4243);
      expect(pidLines()).toEqual(['[reader-foreground] pid 4242', '[reader-foreground] pid 4243']);
    } finally {
      log.mockRestore();
    }
  });

  it('a handle without streams still forks and settles requests', async () => {
    const { client, workers } = clientWithStreams(false);
    const r = client.request<string>((id) => ({ id }));
    expect((workers[0] as WorkerHandle | undefined)?.stdout).toBeUndefined();
    workers[0]!.reply({ id: r.id, type: 'ok', value: 'done' });
    await expect(r.result).resolves.toBe('done');
  });
});
