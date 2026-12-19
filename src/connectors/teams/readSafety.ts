/**
 * The unread-position comparison of the Teams history read (import-full-teams-history, design decision 4): the bounded
 * wait for the conversation store after a cold load, the settled baseline and the field comparison. The read-safety
 * proof of the history import and the diagnosis (`scripts/lib/browserSessionCheck/teamsHistoryDiagnose.ts`) share them;
 * the controlled measurement of task 1.18 used these values.
 */
import { unreadStoreReady, type PositionField, type StoreFacts } from './teamsCache';

/** The bounded wait for the conversation store to fill again after a cold load: attempts and the pause between. */
export const STORE_WAIT_ATTEMPTS = 24;
export const STORE_WAIT_MS = 5_000;
/**
 * The baseline before any read: snapshots of the chosen conversations' unread-position fields, `BASELINE_WAIT_MS`
 * apart, until 2 consecutive snapshots are identical; at most `BASELINE_ROUNDS` snapshots (about 3 minutes).
 */
export const BASELINE_WAIT_MS = 10_000;
export const BASELINE_ROUNDS = 18;
/** The second comparison after a read comes this long after the first. */
export const UNREAD_SETTLE_MS = 20_000;

/** Per field path: the type and whether `after` holds the same value as `before`. A path in one of them only changed. */
export function compareFields(
  before: readonly PositionField[],
  after: readonly PositionField[],
): Map<string, { type: string; unchanged: boolean }> {
  const out = new Map<string, { type: string; unchanged: boolean }>();
  for (const b of before)
    out.set(b.path, { type: b.type, unchanged: after.some((a) => a.path === b.path && a.digest === b.digest) });
  for (const a of after) if (!out.has(a.path)) out.set(a.path, { type: a.type, unchanged: false });
  return out;
}

/** True when a field of the position changed, appeared or went between `before` and `after`. */
export function positionChanged(before: readonly PositionField[], after: readonly PositionField[]): boolean {
  return [...compareFields(before, after).values()].some((field) => !field.unchanged);
}

/**
 * Reads the store until it is ready (`unreadStoreReady`), at most `STORE_WAIT_ATTEMPTS` times, `STORE_WAIT_MS` apart.
 * A cleared client has no store at first: a read that throws counts as not ready.
 */
export async function waitForStore(
  read: () => Promise<StoreFacts>,
  wait: (ms: number) => Promise<void>,
): Promise<{ ready: boolean; attempts: number }> {
  for (let attempt = 1; attempt <= STORE_WAIT_ATTEMPTS; attempt++) {
    const facts = await read().catch(() => null);
    if (facts && unreadStoreReady(facts)) return { ready: true, attempts: attempt };
    if (attempt < STORE_WAIT_ATTEMPTS) await wait(STORE_WAIT_MS);
  }
  return { ready: false, attempts: STORE_WAIT_ATTEMPTS };
}

/**
 * Snapshots of `ids`, `BASELINE_WAIT_MS` apart, until 2 consecutive snapshots are identical for every field of every
 * conversation, at most `BASELINE_ROUNDS` snapshots. Returns the rounds, whether it settled, the last snapshot and, per
 * field path, the conversations that changed during the baseline.
 */
export async function settleBaseline(
  ids: readonly string[],
  read: (ids: string[]) => Promise<StoreFacts>,
  wait: (ms: number) => Promise<void>,
): Promise<{ settled: boolean; rounds: number; last: StoreFacts; changed: Map<string, Set<string>> }> {
  const changed = new Map<string, Set<string>>();
  let previous = await read([...ids]);
  for (let round = 2; round <= BASELINE_ROUNDS; round++) {
    await wait(BASELINE_WAIT_MS);
    const next = await read([...ids]);
    let same = true;
    for (const id of ids)
      for (const [path, field] of compareFields(previous.picks[id] ?? [], next.picks[id] ?? [])) {
        if (field.unchanged) continue;
        same = false;
        changed.set(path, (changed.get(path) ?? new Set<string>()).add(id));
      }
    previous = next;
    if (same) return { settled: true, rounds: round, last: next, changed };
  }
  return { settled: false, rounds: BASELINE_ROUNDS, last: previous, changed };
}
