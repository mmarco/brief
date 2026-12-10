import type { ForkFn, WorkerHandle } from './utility-process-types';
export type { ForkFn, ForkOptions, WorkerHandle } from './utility-process-types';
import { forkOwnedUtility } from './windowsUtilityOwner';
/**
 * Generic main-process client for one long-lived Electron utilityProcess.
 *
 *   caller ──▶ request(build)
 *                ├─ fork the worker lazily (at most ONE live child)
 *                ├─ postMessage(build(id))       id is unique across children
 *                └─ await the reply that settles that id
 *
 *   worker message ──▶ route(msg) ──▶ { id, value }   resolve
 *                                    { id, error }   reject
 *                                    null            side channel, settles nothing
 *
 * Extracted from backfill-client.ts so the backfill worker and the qmd search
 * worker share ONE fork seam, one request-id multiplexer, one crash path and
 * one disposal path. Two copies would mean every fix landing twice.
 *
 * OWNERSHIP. Every request belongs to the child it was sent to:
 *
 *   child A ── request #1, #2
 *   dispose() ─▶ this.child = null, A.kill()
 *   request #3 ─▶ fork child B ── request #3
 *   A's late exit ─▶ rejects #1, #2 only; B and #3 untouched
 *
 * The code this replaces rejected EVERY pending request and nulled the child
 * pointer on ANY exit. A disposed worker whose exit arrived after its
 * replacement had been forked therefore rejected the replacement's requests
 * and orphaned it: the next call forked a third process while the second kept
 * running. Killing a worker on purpose (Clear index kills the qmd worker)
 * makes that ordering routine, so the exit handler now checks ownership, and
 * dispose() resolves only once the killed child has actually exited — callers
 * that delete files the child holds open wait for that.
 */

import type { Readable } from 'node:stream';
import { utilityProcess } from 'electron';
import { onLines } from '../../shared/node/lines.js';

/** A forwarded worker line is cut to this many characters (log-failure-origins D4). */
export const WORKER_LINE_MAX = 500;
/** A worker "line" that never ends is dropped past this, so the buffer stays bounded. */
const WORKER_LINE_BUFFER_MAX = 64 * 1024;

/**
 * The slice of Electron's UtilityProcess this client uses.
 *
 * Named so tests can inject a fake: `utilityProcess.fork` only exists inside a
 * running Electron main process, and everything below is worth testing
 * without one.
 */
export const defaultFork: ForkFn = (workerPath, options) => {
  const fork: ForkFn = (workerPath, options) =>
    utilityProcess.fork(workerPath, [], {
      serviceName: options.serviceName,
      // Piped, not inherited: the dev bundle has no terminal, so inherited
      // output was lost. UtilityClient forwards each line into main's console,
      // which main.log mirrors.
      stdio: 'pipe',
      ...(options.env ? { env: options.env } : {}),
    }) as unknown as WorkerHandle;
  return process.platform === 'win32' ? forkOwnedUtility(workerPath, options, fork) : fork(workerPath, options);
};

/** What `route` returns for a message that settles a request. */
export type Settlement = { id: number; value: unknown } | { id: number; error: Error };

export interface UtilityClientOptions<WorkerMsg> {
  /** Absolute path to the built worker entry. */
  workerPath: string;
  /** Electron's per-process service name (visible in Activity Monitor). */
  serviceName: string;
  /** Prefix for log lines and for the crash error message, e.g. 'backfill'. */
  label: string;
  /** DI seam for tests. Defaults to Electron's utilityProcess.fork. */
  fork?: ForkFn | undefined;
  /** Evaluated at each fork, so a refork picks up changed values. */
  env?: (() => Record<string, string>) | undefined;
  /** Classify one worker message. Return null for side-channel messages. */
  route: (msg: WorkerMsg) => Settlement | null;
  /** Called with each newly forked worker before any request is posted to it (state the worker must hold first). */
  onFork?: ((child: WorkerHandle) => void) | undefined;
  /**
   * A message with no numeric request `id`, with the worker that sent it: a side channel that belongs to the
   * worker, not to one request (the browser page leases). Without this option such a message is dropped.
   */
  onChannelMessage?: ((msg: unknown, child: WorkerHandle) => void) | undefined;
  /** Called after a worker exited and its requests were rejected. */
  onExit?: ((child: WorkerHandle) => void) | undefined;
}

interface Pending {
  owner: WorkerHandle;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

export class UtilityClient<WorkerMsg> {
  private child: WorkerHandle | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly exited = new WeakMap<WorkerHandle, Promise<void>>();
  /** Workers no request may be sent to any more, killed once their last request settles. */
  private readonly retiring = new Set<WorkerHandle>();
  /** Workers already killed for retirement, so a second retire does not kill or log again. */
  private readonly reaped = new WeakSet<WorkerHandle>();
  private readonly opts: UtilityClientOptions<WorkerMsg>;

  constructor(opts: UtilityClientOptions<WorkerMsg>) {
    this.opts = opts;
  }

  /**
   * Send one request and get its id plus a promise for the settling reply.
   *
   * The id is returned so a caller can target the request later (cancel).
   *
   * No built-in per-request deadline here: each protocol applies its own.
   * The reader and retrieval clients end a silent worker with
   * terminateAndSettle; the backfill client ends a run that stops reporting
   * progress and retires its worker (`retire`, refactoring-roadmap-2026-10
   * D9). Worker stdout/stderr reach main.log (forwardOutput).
   */
  request<T>(build: (id: number) => unknown): { id: number; result: Promise<T> } {
    const child = this.ensureChild();
    const id = this.nextId++;
    const result = new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        owner: child,
        resolve: (value) => resolve(value as T),
        reject,
      });
      try {
        child.postMessage(build(id));
      } catch (err) {
        this.pending.delete(id);
        throw err;
      }
    });
    return { id, result };
  }

  /**
   * Fire-and-forget to the CURRENT worker. Never forks: a message such as a
   * cancel, addressed to a worker that is gone, has nothing left to act on.
   */
  post(msg: unknown): void {
    this.child?.postMessage(msg);
  }

  /**
   * Fire-and-forget to the current worker and every retiring one still finishing its requests. Never forks. A
   * worker whose channel is closing is skipped: its exit ends what it held.
   */
  broadcast(msg: unknown): void {
    for (const child of [...(this.child ? [this.child] : []), ...this.retiring]) {
      try {
        child.postMessage(msg);
      } catch {
        // closing
      }
    }
  }

  /** The worker a pending request was sent to, or undefined once it has settled. */
  ownerOf(id: number): WorkerHandle | undefined {
    return this.pending.get(id)?.owner;
  }

  /**
   * Fire-and-forget to the worker that owns request `id`, current or
   * retiring. Returns false, sending nothing, when the request has settled.
   */
  postToOwner(id: number, msg: unknown): boolean {
    const owner = this.pending.get(id)?.owner;
    if (!owner) return false;
    try {
      owner.postMessage(msg);
    } catch {
      // A worker whose channel is closing: its exit settles the request.
      return false;
    }
    return true;
  }

  /** Settle one caller without disturbing other requests on the same child. */
  cancel(id: number, reason: Error = new Error('request-cancelled')): void {
    const pending = this.take(id);
    if (!pending) return;
    pending.reject(reason);
  }

  /**
   * Send no further request to `owner`: the next request forks a fresh
   * worker. Its requests still in flight keep running and settle as usual,
   * and it is killed as soon as none is left (at once when none is). Used
   * when one request on a worker stops making progress while others on it
   * may still be working (refactoring-roadmap-2026-10 D9).
   */
  retire(owner: WorkerHandle): void {
    if (this.child === owner) this.child = null;
    else if (this.retiring.has(owner) || this.reaped.has(owner) || !this.exited.has(owner)) return;
    this.retiring.add(owner);
    this.reap(owner);
  }

  /**
   * Kill the current worker. Resolves once that child has exited.
   *
   * The next request forks a fresh worker immediately, without waiting. The
   * killed child's in-flight requests reject through its own exit event.
   */
  dispose(): Promise<void> {
    const children = [...this.retiring, ...(this.child ? [this.child] : [])];
    this.retiring.clear();
    this.child = null;
    if (children.length === 0) return Promise.resolve();
    const exits = children.map((child) => {
      const exited = this.exited.get(child) ?? Promise.resolve();
      child.kill();
      return exited;
    });
    return Promise.all(exits).then(() => undefined);
  }

  /** How many requests sent to `owner` have not settled yet. */
  pendingCount(owner: WorkerHandle): number {
    let n = 0;
    for (const p of this.pending.values()) if (p.owner === owner) n++;
    return n;
  }

  /**
   * Kill one worker, current or retiring, settling every request it still
   * holds with `reason` (a wedged worker's requests would never settle).
   * Resolves once it has exited. The next request forks a fresh worker.
   */
  terminateOwner(owner: WorkerHandle, reason: Error): Promise<void> {
    if (this.child === owner) this.child = null;
    this.retiring.delete(owner);
    this.reaped.add(owner);
    for (const [id, pending] of this.pending) {
      if (pending.owner !== owner) continue;
      this.pending.delete(id);
      pending.reject(reason);
    }
    const exited = this.exited.get(owner) ?? Promise.resolve();
    owner.kill();
    return exited;
  }

  /** Hard-timeout path: settle every request of this child before refork. */
  terminateAndSettle(reason: Error): Promise<void> {
    const child = this.child;
    if (!child) return Promise.resolve();
    this.child = null;
    for (const [id, pending] of this.pending) {
      if (pending.owner !== child) continue;
      this.pending.delete(id);
      pending.reject(reason);
    }
    const exited = this.exited.get(child) ?? Promise.resolve();
    child.kill();
    return exited;
  }

  /** Remove one pending request; a retiring worker left with none is killed. */
  private take(id: number): Pending | undefined {
    const pending = this.pending.get(id);
    if (!pending) return undefined;
    this.pending.delete(id);
    this.reap(pending.owner);
    return pending;
  }

  /** Kill a retiring worker that has no request left. */
  private reap(owner: WorkerHandle): void {
    if (!this.retiring.has(owner)) return;
    for (const p of this.pending.values()) if (p.owner === owner) return;
    this.retiring.delete(owner);
    this.reaped.add(owner);
    console.warn(`[${this.opts.label}] retired worker has no request left; killing it`);
    owner.kill();
  }

  private ensureChild(): WorkerHandle {
    if (this.child) return this.child;
    const { label } = this.opts;
    const env = this.opts.env?.();
    const child = (this.opts.fork ?? defaultFork)(this.opts.workerPath, {
      serviceName: this.opts.serviceName,
      ...(env ? { env } : {}),
    });
    console.log(`[${label}] forked worker: ${this.opts.workerPath}`);
    logPid(child, label);
    forwardOutput(child, label);

    let markExited: () => void = () => undefined;
    this.exited.set(
      child,
      new Promise<void>((resolve) => {
        markExited = resolve;
      }),
    );

    child.on('message', (raw: unknown) => {
      // Side channels (tokens/progress) must be owner-fenced too. A retired
      // child cannot publish a late update into a newer request's lifecycle.
      const id = raw !== null && typeof raw === 'object' && 'id' in raw ? raw.id : undefined;
      if (id === undefined && !this.reaped.has(child)) {
        this.opts.onChannelMessage?.(raw, child);
        return;
      }
      if (typeof id !== 'number' || this.pending.get(id)?.owner !== child) return;
      const settled = this.opts.route(raw as WorkerMsg);
      if (!settled) return;
      // Only the child a request was sent to can settle it.
      if (this.pending.get(settled.id)?.owner !== child) return;
      const p = this.take(settled.id)!;
      if ('error' in settled) p.reject(settled.error);
      else p.resolve(settled.value);
    });

    child.on('exit', (code) => {
      // Reject this child's requests rather than leave callers waiting on a
      // promise that can never settle. Requests owned by a newer child stay.
      const err = new Error(`${label} worker exited (code ${code})`);
      for (const [id, p] of this.pending) {
        if (p.owner !== child) continue;
        this.pending.delete(id);
        p.reject(err);
      }
      if (this.child === child) {
        this.child = null;
        console.warn(`[${label}] worker exited with code ${code}; will refork on next use`);
      }
      this.retiring.delete(child);
      this.opts.onExit?.(child);
      markExited();
    });

    this.child = child;
    this.opts.onFork?.(child);
    return child;
  }
}

/**
 * Log the worker's pid once, as `[<label>] pid <n>` and nothing else. `ps`
 * shows the same command line for every Node utility process, so this line is
 * how an owned UAT run finds one reader lane before signalling it
 * (complete-uat-ws10-navigation-recovery D8). Electron sets `pid` at spawn.
 */
function logPid(child: WorkerHandle, label: string): void {
  const write = (): void => {
    if (typeof child.pid === 'number') console.log(`[${label}] pid ${child.pid}`);
  };
  if (typeof child.pid === 'number') write();
  else child.once?.('spawn', write);
}

/**
 * Write each line a worker prints into main's console under its label, so it
 * lands in main.log (log-failure-origins D4). Split on '\n' only through the
 * shared splitter, never node:readline (U+2028/U+2029 would split a line).
 * Every line is cut to WORKER_LINE_MAX characters.
 */
function forwardOutput(child: WorkerHandle, label: string): void {
  const forward = (
    stream: NodeJS.ReadableStream | null | undefined,
    tag: 'out' | 'err',
    write: (line: string) => void,
  ): void => {
    if (!stream) return;
    // Electron types a piped stream as NodeJS.ReadableStream; at runtime it is
    // a node:stream Readable, and onLines uses only its 'data' and 'end' events.
    onLines(
      stream as Readable,
      (line) => {
        const text = line.endsWith('\r') ? line.slice(0, -1) : line;
        write(`[${label}:${tag}] ${text.length > WORKER_LINE_MAX ? text.slice(0, WORKER_LINE_MAX) : text}`);
      },
      {
        maxLine: WORKER_LINE_BUFFER_MAX,
        onOverflow: () => write(`[${label}:${tag}] (a line over ${WORKER_LINE_BUFFER_MAX} characters was dropped)`),
      },
    );
  };
  forward(child.stdout, 'out', (line) => console.log(line));
  forward(child.stderr, 'err', (line) => console.error(line));
}
