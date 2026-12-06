/**
 * The reader's scheduling rules (refactoring-roadmap-2026-10 D5). The key and
 * the priority are pure functions here, each with its own test; `ReaderClient`
 * holds the queue and the deadline timers (monotonic `setTimeout`s, never a
 * wall-clock comparison) and sends one read at a time.
 *
 *   read(name, args) ──▶ readKey ── queued twin? ── yes ──▶ the twin's promise
 *                                       │ no
 *                                       ▼
 *                         queue ──▶ pickNext(queue, now) ──▶ the worker
 *
 * Three rules:
 * - Coalescing: two reads with the same name and arguments, while the first
 *   is still queued, share one answer. A read already sent is never joined:
 *   its snapshot may predate a commit the second caller has already seen
 *   (a read choice saved a moment ago), and sharing it would show that caller
 *   the state before its own change.
 * - Priority: pages, details and histories go before counts and summaries,
 *   so scrolling never waits behind a count; a count that has waited
 *   COUNT_AGING_MS counts as a page, so it is never starved. Arrival order
 *   holds within a class.
 * - Deadlines: each read has its own timer, started when it is asked (queue
 *   wait included) and restarted when an identical read joins it while it is
 *   still queued, so each caller gets the full deadline; past it, that read
 *   fails alone. The worker is ended only
 *   when the read it is answering has had no reply within the deadline
 *   (ReaderClient's liveness timer, monotonic: no wall-clock re-check).
 */

import type { ReadPriority } from '../../db/readerReads';
// Declared beside the reads it classifies (src/db/readerReads.ts); re-exported for the queue's callers.
export type { ReadPriority };

/** A count waiting this long is answered among the pages, in its arrival order. */
export const COUNT_AGING_MS = 2_000;

/**
 * JSON with object keys sorted at every depth, so `{a, b}` and `{b, a}` are
 * one read. `undefined` properties drop out as JSON drops them, which is how
 * the arguments cross to the worker anyway (structured clone keeps them, but
 * no read tells an absent option from an undefined one).
 */
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) => {
    if (inner === null || typeof inner !== 'object' || Array.isArray(inner)) return inner;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(inner).sort()) sorted[key] = (inner as Record<string, unknown>)[key];
    return sorted;
  });
}

/** The coalescing key: the read's name plus its arguments. */
export function readKey(name: string, args: readonly unknown[]): string {
  return `${name}:${stableJson(args)}`;
}

export interface QueuedRead {
  priority: ReadPriority;
  /** When the read was asked (ReaderClient's `Date.now()`). */
  askedAt: number;
  /** Arrival order; breaks ties of `askedAt`. */
  seq: number;
}

/** A count that has waited COUNT_AGING_MS is answered as a page. */
export function effectivePriority(read: QueuedRead, now: number): ReadPriority {
  return read.priority === 'page' || now - read.askedAt >= COUNT_AGING_MS ? 'page' : 'count';
}

/** The index of the read to send next: the first page (aged counts included) in arrival order, else the first count; -1 when empty. */
export function pickNext(queue: readonly QueuedRead[], now: number): number {
  let best = -1;
  let bestPage = false;
  queue.forEach((read, index) => {
    const page = effectivePriority(read, now) === 'page';
    const current = queue[best];
    if (!current || (page && !bestPage) || (page === bestPage && read.seq < current.seq)) {
      best = index;
      bestPage = page;
    }
  });
  return best;
}
