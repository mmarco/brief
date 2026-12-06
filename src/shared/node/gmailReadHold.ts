/**
 * Compose takes precedence over acquisition (add-gmail-compose D10): a
 * process-local registry of the Gmail accounts whose acquisition is held
 * while the user composes, so the account's draft saves and sends get Gmail's
 * per-user quota first.
 *
 *   main's GmailComposeService ── holdGmailReads(key, untilMs) ──▶ main's registry
 *                               └─ BackfillClient.holdGmailReads ─▶ worker's registry
 *   GogRunner (read client) ── beforeSpawn ── gmailReadGate(key): throws GmailReadHeldError
 *   main's scheduler ── gmailReadsHeld(key): starts no Gmail run; onGmailReadsLifted: runs it again
 *
 * A held run ends; it does not wait (D10): the Google sources of every account
 * share one sync lane, so a run waiting in place would hold all of them. The
 * Gmail driver turns GmailReadHeldError into a yielded run (committed pages
 * kept, nothing recorded as a failure). A hold is a lease: it lapses at
 * `untilMs` by itself, so a main that stops renewing it never strands an
 * import. `untilMs: 0` (or any time already past) lifts it at once. Running
 * gog processes finish; no new one starts. Keys are Gmail source account ids;
 * nothing here is logged.
 */

/** A Gmail read refused because compose holds the account (D10); the driver ends the run as yielded. */
export class GmailReadHeldError extends Error {
  constructor() {
    super('gmail-read-held');
    this.name = 'GmailReadHeldError';
  }
}

export interface GmailReadHoldClock {
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
}

export interface GmailReadHolds {
  /** Hold `key`'s reads until `untilMs` (epoch ms), replacing any earlier lease; 0 or a past time lifts it. */
  hold(key: string, untilMs: number): void;
  release(key: string): void;
  /** Resolves when `key` is not held; rejects with the signal's reason when it aborts first. */
  wait(key: string, signal?: AbortSignal): Promise<void>;
  isHeld(key: string): boolean;
  /** Calls `fn` with each key whose hold ends (released, lifted with 0, or lapsed); returns the unsubscribe. */
  onLift(fn: (key: string) => void): () => void;
}

interface Held {
  untilMs: number;
  timer: unknown;
  waiters: Set<() => void>;
}

const realClock: GmailReadHoldClock = {
  now: () => Date.now(),
  setTimer: (fn, ms) => {
    const timer = setTimeout(fn, ms);
    timer.unref?.();
    return timer;
  },
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export function createGmailReadHolds(clock: GmailReadHoldClock = realClock): GmailReadHolds {
  const held = new Map<string, Held>();
  const lifted = new Set<(key: string) => void>();

  const lift = (key: string): void => {
    const entry = held.get(key);
    if (!entry) return;
    held.delete(key);
    clock.clearTimer(entry.timer);
    for (const wake of entry.waiters) wake();
    for (const fn of [...lifted]) fn(key);
  };

  const isHeld = (key: string): boolean => {
    const entry = held.get(key);
    if (!entry) return false;
    if (entry.untilMs > clock.now()) return true;
    lift(key);
    return false;
  };

  return {
    hold(key, untilMs) {
      const left = untilMs - clock.now();
      if (left <= 0) {
        lift(key);
        return;
      }
      const entry = held.get(key) ?? { untilMs, timer: undefined, waiters: new Set<() => void>() };
      clock.clearTimer(entry.timer);
      entry.untilMs = untilMs;
      entry.timer = clock.setTimer(() => {
        if (held.get(key) === entry) lift(key);
      }, left);
      held.set(key, entry);
    },
    release: lift,
    isHeld,
    onLift(fn) {
      lifted.add(fn);
      return () => lifted.delete(fn);
    },
    wait(key, signal) {
      if (signal?.aborted) return Promise.reject(signal.reason as Error);
      if (!isHeld(key)) return Promise.resolve();
      const entry = held.get(key)!;
      return new Promise<void>((resolve, reject) => {
        const onAbort = (): void => {
          entry.waiters.delete(wake);
          reject(signal?.reason as Error);
        };
        const wake = (): void => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        };
        entry.waiters.add(wake);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    },
  };
}

/** This process's registry. */
const holds = createGmailReadHolds();

export function holdGmailReads(key: string, untilMs: number): void {
  holds.hold(key, untilMs);
}

export function releaseGmailReads(key: string): void {
  holds.release(key);
}

export function waitForGmailReads(key: string, signal?: AbortSignal): Promise<void> {
  return holds.wait(key, signal);
}

/** Whether `key`'s reads are held in this process now. */
export function gmailReadsHeld(key: string): boolean {
  return holds.isHeld(key);
}

/** Calls `fn` with each key whose hold ends in this process; returns the unsubscribe. */
export function onGmailReadsLifted(fn: (key: string) => void): () => void {
  return holds.onLift(fn);
}

/**
 * The read client's `beforeSpawn` for one Gmail account, called right before
 * each gog spawn (after the token step, on every attempt): throws
 * GmailReadHeldError while the account is held, so no new read starts.
 */
export function gmailReadGate(key: string, registry: GmailReadHolds = holds): () => void {
  return () => {
    if (registry.isHeld(key)) throw new GmailReadHeldError();
  };
}
