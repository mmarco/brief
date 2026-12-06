/** Backfill-process ownership of complete Slack operations and helper invocations. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { runActivityReporter } from '../shared/node/runActivity';

type Kind = 'acquire' | 'send' | 'check' | 'release';
interface Pending {
  kind: Kind;
  signal: AbortSignal;
  work: () => Promise<unknown>;
  resolve(value: unknown): void;
  reject(reason: unknown): void;
  detach(): void;
}
interface Lane {
  pending: Pending[];
  running: boolean;
  kind: Kind | null;
  sends: number;
  lastSend: number | null;
  quiet: Array<() => void>;
}
const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const done = () => {
      signal.removeEventListener('abort', abort);
      resolve();
    };
    const timer = setTimeout(done, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
  });
export function createSlackWorkQueue(
  options: {
    now?: () => number;
    sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
    yieldRead?: (accountId: string) => void;
  } = {},
) {
  const lanes = new Map<string, Lane>(),
    backgrounds = new Map<string, (kind: Kind) => void>(),
    now = options.now ?? Date.now,
    sleep = options.sleep ?? pause;
  function lane(id: string): Lane {
    let value = lanes.get(id);
    if (!value)
      lanes.set(id, (value = { pending: [], running: false, kind: null, sends: 0, lastSend: null, quiet: [] }));
    return value;
  }
  async function drain(l: Lane): Promise<void> {
    if (l.running) return;
    l.running = true;
    try {
      while (l.pending.length) {
        let index = l.pending.findIndex((p) => p.kind === 'release');
        if (index < 0 && l.sends >= 3) index = l.pending.findIndex((p) => p.kind === 'acquire');
        if (index < 0) index = l.pending.findIndex((p) => p.kind === 'send');
        if (index < 0) index = 0;
        const p = l.pending.splice(index, 1)[0]!;
        p.detach();
        l.kind = p.kind;
        try {
          p.signal.throwIfAborted();
          if (p.kind === 'send') {
            const wait = l.lastSend === null ? 0 : Math.max(0, 1000 - (now() - l.lastSend));
            if (wait) await sleep(wait, p.signal);
            p.signal.throwIfAborted();
            l.lastSend = now();
            l.sends++;
          } else if (p.kind === 'acquire') l.sends = 0;
          p.resolve(await p.work());
        } catch (error) {
          p.reject(error);
        }
      }
    } finally {
      l.kind = null;
      l.running = false;
      for (const resolve of l.quiet.splice(0)) resolve();
    }
  }
  function run<T>(id: string, kind: Kind, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    const l = lane(id),
      report = runActivityReporter();
    return new Promise<T>((resolve, reject) => {
      const activity = setInterval(report, 1000);
      const p: Pending = {
        kind,
        signal,
        work,
        resolve: (v) => resolve(v as T),
        reject,
        detach: () => {
          clearInterval(activity);
          signal.removeEventListener('abort', abort);
        },
      };
      const abort = () => {
        const index = l.pending.indexOf(p);
        if (index >= 0) {
          l.pending.splice(index, 1);
          p.detach();
          reject(signal.reason);
        }
      };
      signal.addEventListener('abort', abort, { once: true });
      l.pending.push(p);
      if (kind === 'send' && l.kind === 'acquire') options.yieldRead?.(id);
      // A background run gives way to any other work of its workspace, of every kind.
      if (l.kind !== null) backgrounds.get(id)?.(kind);
      void drain(l);
    });
  }
  return {
    run,
    /** Whether work of this workspace waits behind the operation that runs now. */
    waiting: (id: string): boolean => (lanes.get(id)?.pending.length ?? 0) > 0,
    /**
     * What waits behind the operation that runs now: nothing, only acquisition (a check or a download), or work that
     * goes first (`urgent`: a send or a release).
     */
    waitingKind: (id: string): 'none' | 'acquire' | 'urgent' => {
      const pending = lanes.get(id)?.pending ?? [];
      if (pending.length === 0) return 'none';
      return pending.every((p) => p.kind === 'acquire') ? 'acquire' : 'urgent';
    },
    /**
     * A background run (custom emoji downloads) registers `request` while it holds the workspace: it is called each
     * time other work of the workspace starts to wait, with that work's kind. Returns the function that ends the
     * registration.
     */
    background: (id: string, request: (kind: Kind) => void): (() => void) => {
      backgrounds.set(id, request);
      return () => {
        if (backgrounds.get(id) === request) backgrounds.delete(id);
      };
    },
    quiesce: (id: string): Promise<void> => {
      const l = lane(id);
      return l.running || l.pending.length ? new Promise((r) => l.quiet.push(r)) : Promise.resolve();
    },
  };
}
const readYields = new Map<string, () => void>();
const queue = createSlackWorkQueue({ yieldRead: (id) => readYields.get(id)?.() });
const owner = new AsyncLocalStorage<string>();
export const ownsSlackWork = (id: string): boolean => owner.getStore() === id;
export function runSlackWork<T>(id: string, kind: Kind, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  if (ownsSlackWork(id)) return work();
  return queue.run(id, kind, signal, () => owner.run(id, work));
}
export const quiesceSlackWork = queue.quiesce;
export const slackWorkWaiting = queue.waiting;
export const slackWorkWaitingKind = queue.waitingKind;
export const registerSlackBackgroundYield = queue.background;
export const requestSlackReadYield = (id: string): void => {
  readYields.get(id)?.();
};
export function registerSlackReadYield(id: string, request: () => void): () => void {
  readYields.set(id, request);
  return () => {
    if (readYields.get(id) === request) readYields.delete(id);
  };
}
const helperTurns = new Map<string, Promise<void>>();
export async function runSlackHelperTurn<T>(id: string, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  const before = helperTurns.get(id) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((r) => {
      release = r;
    }),
    tail = before.then(() => mine);
  helperTurns.set(id, tail);
  void tail.then(() => {
    if (helperTurns.get(id) === tail) helperTurns.delete(id);
  });
  const report = runActivityReporter(),
    activity = setInterval(report, 1000);
  try {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      void before.then(() => {
        signal.removeEventListener('abort', abort);
        resolve();
      });
    });
    signal.throwIfAborted();
    return await work();
  } finally {
    clearInterval(activity);
    release();
  }
}
