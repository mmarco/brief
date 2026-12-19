import { AsyncLocalStorage } from 'node:async_hooks';

/** A successful exact-identity browser read in one acquisition run. */
const current = new AsyncLocalStorage<{ report: (completedAt: number) => void; lastAt: number | null }>();
const REPORT_INTERVAL_MS = 60_000;

export function withAuthenticatedRead<T>(report: (completedAt: number) => void, run: () => T): T {
  return current.run({ report, lastAt: null }, run);
}

/** Call only after a live provider read has confirmed the expected identity. */
export function noteAuthenticatedRead(completedAt = Date.now()): void {
  const active = current.getStore();
  if (!active || (active.lastAt !== null && completedAt - active.lastAt < REPORT_INTERVAL_MS)) return;
  active.lastAt = completedAt;
  active.report(completedAt);
}
