import { currentTurns } from './requestTurns';
/**
 * Pace and footprint (add-browser-session-sources D8). For each account, Brief makes 1 provider request at a time
 * with a fixed delay between requests, and waits longer after the provider asks it to slow down. Each throttle
 * doubles the wait up to a maximum. A provider's own retry time wins when it is longer. A success resets the wait.
 * The exact delays are tuned during the session soak (design, open questions); they change no behavior here.
 */
import type { BrowserProvider } from '../../web/browserSession';
import { abortableSleep, systemClock, type Clock } from './clock';

export interface Pacer {
  /** Resolves when the next request can start. Rejects with an AbortError when `signal` aborts the wait. */
  beforeRequest(signal: AbortSignal): Promise<void>;
  /** The provider asked Brief to slow down, with its own retry time when it gave one. */
  throttled(retryAfterMs?: number): void;
  succeeded(): void;
}

export const PACING: Readonly<Record<BrowserProvider, { delayMs: number; maxBackoffMs: number }>> = Object.freeze({
  google: { delayMs: 1_000, maxBackoffMs: 120_000 },
  microsoft: { delayMs: 1_000, maxBackoffMs: 120_000 },
  slack: { delayMs: 1_500, maxBackoffMs: 300_000 },
  whatsapp: { delayMs: 2_000, maxBackoffMs: 300_000 },
  apple: { delayMs: 1_000, maxBackoffMs: 120_000 },
});

export function createPacer(o: { delayMs: number; maxBackoffMs: number; clock: Clock }): Pacer {
  let wait = o.delayMs;
  /** A provider retry time longer than `wait`, for the next gap only. */
  let override: number | null = null;
  let lastStart: number | null = null;
  let queue: Promise<void> = Promise.resolve();

  return {
    beforeRequest(signal) {
      const turn = queue.then(async () => {
        if (signal.aborted)
          throw signal.reason instanceof Error ? signal.reason : new DOMException('aborted', 'AbortError');
        if (lastStart !== null) {
          const due = lastStart + (override ?? wait) - o.clock.now();
          if (due > 0) await abortableSleep(o.clock, due, signal);
        }
        override = null;
        lastStart = o.clock.now();
      });
      queue = turn.catch(() => undefined);
      return turn;
    },
    throttled(retryAfterMs) {
      wait = Math.min(wait * 2, o.maxBackoffMs);
      override = retryAfterMs !== undefined && retryAfterMs > wait ? retryAfterMs : null;
      currentTurns()?.end('request', override ?? wait);
    },
    succeeded() {
      wait = o.delayMs;
      override = null;
    },
  };
}

/**
 * One pace per provider account and browser port. A new page lease must keep the last request and throttle state of
 * that account. Weak ownership releases the pace when the browser port goes away; another account has its own pace.
 */
const accountPaces = new WeakMap<object, Map<string, Pacer>>();

export function accountPacer(
  port: object,
  provider: BrowserProvider,
  accountKey: string,
  clock: Clock = systemClock,
): Pacer {
  let accounts = accountPaces.get(port);
  if (!accounts) {
    accounts = new Map();
    accountPaces.set(port, accounts);
  }
  const key = `${provider}\u0000${accountKey.trim().toLowerCase()}`;
  let pacer = accounts.get(key);
  if (!pacer) {
    pacer = createPacer({ ...PACING[provider], clock });
    accounts.set(key, pacer);
  }
  return pacer;
}

// A single import may fan out into parallel reads. Each grant has one outstanding
// permit. Wait outside the shared pacer so a sibling can finish during a retry.
const pendingRequests = new WeakMap<object, Promise<void>>();
export async function pacedRequest(pacer: Pacer, signal: AbortSignal): Promise<Disposable> {
  const turns = currentTurns();
  if (!turns) {
    await pacer.beforeRequest(signal);
    return { [Symbol.dispose]() {} };
  }
  const previous = pendingRequests.get(turns);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  pendingRequests.set(turns, held);
  await previous;
  const finish = () => {
    if (pendingRequests.get(turns) === held) pendingRequests.delete(turns);
    release();
  };
  try {
    signal.throwIfAborted();
    await pacer.beforeRequest(signal);
    await turns.begin('request');
    signal.throwIfAborted();
    return {
      [Symbol.dispose]() {
        try {
          turns.end('request');
        } finally {
          finish();
        }
      },
    };
  } catch (error) {
    try {
      turns.end('request');
    } finally {
      finish();
    }
    throw error;
  }
}
