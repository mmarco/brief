import { checkConflict, connectionCheckLimit } from './checkPolicy';
import type { BrowserAccountKey } from '../../shared/web/browserSession';
import type { AccountVerificationStatus } from '../../shared/web/types/settings';

/** The generation changes when an identity is disconnected or signed in again. */
export interface VerificationIdentity extends BrowserAccountKey {
  generation: string | number;
}

export type VerificationOutcome = 'verified' | 'busy' | 'unavailable' | 'sign-in-needed' | 'needs-update';
export type VerificationStatus = AccountVerificationStatus;

interface Clock {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): ReturnType<typeof setTimeout>;
  clearTimeout(timer: ReturnType<typeof setTimeout>): void;
}

export interface ConnectionVerificationDeps {
  /** Return only enabled, connected browser identities. Shared services may return the same identity. */
  list(): readonly VerificationIdentity[];
  /** Read the exact identity with the existing browser page lease. Release it after the read. */
  verify(identity: VerificationIdentity, signal: AbortSignal): Promise<VerificationOutcome>;
  /** Apply an accepted result to durable account and source state. */
  onResult?(identity: VerificationIdentity, outcome: VerificationOutcome, token: number): void;
  /** Publish a new status projection. */
  changed?(): void;
  clock?: Clock;
  random?(): number;
  cooldown?(identity: VerificationIdentity): number;
}

export interface ConnectionVerification {
  start(): void;
  firstPass(): Promise<void>;
  check(identity?: VerificationIdentity): void;
  timing(identity: VerificationIdentity): { verifiedAt: number | null; retryAt: number | null } | undefined;
  reconcile(): void;
  wake(): void;
  activity(identity: VerificationIdentity): void;
  invalidate(identity: VerificationIdentity): void;
  status(identity: VerificationIdentity): VerificationStatus | null;
  stop(): void;
}

interface Entry {
  batch: boolean;
  first: Promise<void>;
  settle: () => void;
  identity: VerificationIdentity;
  status: VerificationStatus | null;
  dueAt: number;
  verifiedAt: number | null;
  retry: number;
  sequence: number;
  terminal: boolean;
  wakeDuringCheck: boolean;
}

const IDLE_MS = 30 * 60_000;
const RETRY_MS = [60_000, 5 * 60_000, 15 * 60_000] as const;
const keyOf = (identity: BrowserAccountKey): string => `${identity.provider}\u0000${identity.accountKey}`;

export function createConnectionVerification(deps: ConnectionVerificationDeps): ConnectionVerification {
  const clock: Clock = deps.clock ?? {
    now: () => Date.now(),
    setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
    clearTimeout: (timer) => clearTimeout(timer),
  };
  const random = deps.random ?? Math.random;
  const entries = new Map<string, Entry>();
  let started = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const running = new Map<Entry, AbortController>();
  function eligible(entry: Entry) {
    if (entry.terminal || running.size >= connectionCheckLimit(entry.batch ? 'startup' : 'idle')) return false;
    return ![...running.keys()].some((other) => checkConflict(entry.identity, other.identity));
  }
  let nextSequence = 0;

  function publish(entry: Entry, status: VerificationStatus | null, notify = true): boolean {
    if (entry.status === status) return false;
    entry.status = status;
    if (notify) deps.changed?.();
    return true;
  }

  function clearTimer(): void {
    if (timer !== null) clock.clearTimeout(timer);
    timer = null;
  }

  function schedule(): void {
    clearTimer();
    if (!started) return;
    const now = clock.now();
    let soonest = Infinity;
    for (const entry of entries.values()) {
      if (eligible(entry)) soonest = Math.min(soonest, entry.dueAt);
    }
    if (soonest === Infinity) return;
    timer = clock.setTimeout(
      () => {
        timer = null;
        pump();
      },
      Math.max(0, soonest - now),
    );
  }

  function retryDelay(retry: number): number {
    const base = RETRY_MS[Math.min(retry, RETRY_MS.length - 1)] ?? RETRY_MS[2];
    return Math.round(base * (0.9 + random() * 0.2));
  }

  function pump(): void {
    if (!started) return;
    const now = clock.now();
    while (started) {
      const ready = [...entries.values()].filter((item) => item.dueAt <= now && eligible(item));
      const entry =
        ready.find(
          (item) => ![...running.keys()].some((other) => other.identity.provider === item.identity.provider),
        ) ?? ready[0];
      if (!entry) break;
      dispatch(entry);
    }
    schedule();
  }
  function dispatch(entry: Entry) {
    const until = deps.cooldown?.(entry.identity) ?? 0;
    if (until > clock.now()) {
      entry.batch = false;
      entry.dueAt = until;
      entry.settle();
      publish(entry, 'unavailable');
      return;
    }
    const abort = new AbortController();
    running.set(entry, abort);
    entry.batch = false;
    const sequence = ++nextSequence;
    entry.sequence = sequence;
    entry.dueAt = Infinity;
    publish(entry, 'checking');
    void Promise.resolve()
      .then(() => deps.verify(entry.identity, abort.signal))
      .catch((): VerificationOutcome => 'unavailable')
      .then((outcome) => {
        if (!started || abort.signal.aborted || entries.get(keyOf(entry.identity)) !== entry) return;
        if (entry.sequence !== sequence) return;
        try {
          deps.onResult?.(entry.identity, outcome, sequence);
        } catch {
          // A durable reconciliation failure leaves this check inconclusive and due for retry.
          outcome = 'unavailable';
        }
        if (!started || abort.signal.aborted || entries.get(keyOf(entry.identity)) !== entry) return;
        if (entry.sequence !== sequence) return;
        const at = clock.now();
        let statusChanged = false;
        if (outcome === 'verified') {
          entry.verifiedAt = at;
          entry.retry = 0;
          entry.dueAt = at + IDLE_MS;
          statusChanged = publish(entry, 'verified', false);
        } else if (outcome === 'busy') {
          // Waiting for another browser operation gives no evidence about the provider session.
          entry.dueAt = at + 15_000;
        } else if (outcome === 'unavailable') {
          entry.dueAt = entry.wakeDuringCheck ? at : at + retryDelay(entry.retry);
          entry.retry++;
          statusChanged = publish(entry, 'unavailable', false);
        } else {
          entry.terminal = true;
          entry.dueAt = Infinity;
          statusChanged = publish(entry, null, false);
        }
        entry.wakeDuringCheck = false;
        if (statusChanged || entry.status !== 'verified') deps.changed?.();
      })
      .finally(() => {
        running.delete(entry);
        entry.settle();
        if (started) pump();
      });
    schedule();
  }

  function reconcile(): void {
    if (!started) return;
    const candidates = new Map<string, VerificationIdentity>();
    for (const identity of deps.list()) candidates.set(keyOf(identity), identity);
    for (const [key, entry] of entries) {
      const candidate = candidates.get(key);
      if (candidate && candidate.generation === entry.identity.generation) continue;
      entries.delete(key);
      running.get(entry)?.abort();
      entry.settle();
      deps.changed?.();
    }
    for (const [key, identity] of candidates) {
      if (entries.has(key)) continue;
      let settle!: () => void;
      const first = new Promise<void>((resolve) => {
        settle = resolve;
      });
      entries.set(key, {
        first,
        settle,
        batch: true,
        identity,
        status: 'checking',
        dueAt: clock.now(),
        verifiedAt: null,
        retry: 0,
        sequence: ++nextSequence,
        terminal: false,
        wakeDuringCheck: false,
      });
      deps.changed?.();
    }
    pump();
  }

  function status(identity: VerificationIdentity): VerificationStatus | null {
    if (!started) return null;
    const entry = entries.get(keyOf(identity));
    return entry?.identity.generation === identity.generation ? entry.status : null;
  }

  function activity(identity: VerificationIdentity): void {
    const entry = entries.get(keyOf(identity));
    if (!started || !entry || entry.identity.generation !== identity.generation || entry.terminal) return;
    const at = clock.now();
    const sequence = ++nextSequence;
    entry.sequence = sequence;
    try {
      deps.onResult?.(entry.identity, 'verified', sequence);
    } catch {
      entry.dueAt = at + retryDelay(entry.retry++);
      publish(entry, 'unavailable');
      schedule();
      return;
    }
    if (!started || entries.get(keyOf(identity)) !== entry || entry.identity.generation !== identity.generation) return;
    running.get(entry)?.abort();
    entry.settle();
    entry.batch = false;
    entry.verifiedAt = at;
    entry.retry = 0;
    entry.dueAt = at + IDLE_MS;
    entry.wakeDuringCheck = false;
    const statusChanged = publish(entry, 'verified', false);
    if (statusChanged) deps.changed?.();
    schedule();
  }

  function invalidate(identity: VerificationIdentity): void {
    const key = keyOf(identity);
    const entry = entries.get(key);
    if (!entry || entry.identity.generation !== identity.generation) return;
    entries.delete(key);
    running.get(entry)?.abort();
    entry.settle();
    deps.changed?.();
    if (started) pump();
  }

  return {
    start() {
      if (started) return;
      started = true;
      reconcile();
    },
    firstPass: async () => {
      await Promise.all([...entries.values()].map((entry) => entry.first));
    },
    timing(identity) {
      const entry = entries.get(keyOf(identity));
      if (!entry || identity.generation !== entry.identity.generation) return undefined;
      return {
        verifiedAt: entry.verifiedAt,
        retryAt:
          entry.status !== 'verified' && Number.isFinite(entry.dueAt) && entry.dueAt > clock.now() ? entry.dueAt : null,
      };
    },
    check(identity) {
      if (!started) return;
      reconcile();
      for (const entry of entries.values()) {
        if (
          identity &&
          (keyOf(identity) !== keyOf(entry.identity) || identity.generation !== entry.identity.generation)
        )
          continue;
        if (entry.terminal || running.has(entry) || entry.batch) continue;
        entry.batch = true;
        entry.dueAt = clock.now();
        publish(entry, 'checking', false);
      }
      deps.changed?.();
      pump();
    },
    reconcile,
    wake() {
      if (!started) return;
      reconcile();
      const now = clock.now();
      for (const entry of entries.values()) {
        if (
          entry.terminal ||
          (entry.status === 'verified' && entry.verifiedAt !== null && now - entry.verifiedAt < IDLE_MS)
        )
          continue;
        if (running.has(entry)) entry.wakeDuringCheck = true;
        else entry.dueAt = now;
      }
      pump();
    },
    activity,
    invalidate,
    status,
    stop() {
      if (!started) return;
      started = false;
      clearTimer();
      for (const abort of running.values()) abort.abort();
      for (const entry of entries.values()) entry.settle();
      entries.clear();
      deps.changed?.();
    },
  };
}
