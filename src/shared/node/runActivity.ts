/**
 * Which source run the current code works for, so that code deep inside a
 * driver can say "this run is still moving" without being handed a callback
 * (refactoring-roadmap-2026-10 D9).
 *
 *   backfill worker ── withRunActivity(reporter, run) ── driver
 *                                                         ├─ accepts a page     noteRunActivity()
 *                                                         ├─ a helper line      onLines → reporter
 *                                                         └─ a file grows       watchSourceFileProgress → reporter
 *
 * The reporter is throttled (`throttledReporter`), so a chatty helper costs
 * one message every few seconds. Main's BackfillClient ends a run that
 * reports nothing for its progress deadline. Outside a run (main's own
 * output forwarding, a unit test) every call here is a no-op.
 *
 * A callback that runs outside the run's async context (a stream listener
 * set up once) captures `runActivityReporter()` when it is set up.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

import {
  combineNotes,
  mergeImportProgress,
  type ImportProgress,
  type ImportProgressNote,
  type ImportProgressReport,
} from '../web/importProgress.js';

/** Called with nothing for "still moving", or with a typed note of what the run has done (show-import-progress D1). */
export type RunActivityReporter = (note?: ImportProgressNote) => void;

export interface ThrottledReporter extends RunActivityReporter {
  /** Send a snapshot still held back by the throttle now. */
  flush(): void;
}

/** At most one progress message per run in this many milliseconds. */
export const RUN_ACTIVITY_INTERVAL_MS = 5_000;

const current = new AsyncLocalStorage<RunActivityReporter>();
const nothing: RunActivityReporter = () => undefined;

const realTimer = {
  set(fn: () => void, ms: number): unknown {
    const h = setTimeout(fn, ms);
    h.unref?.();
    return h;
  },
  clear(h: unknown): void {
    clearTimeout(h as ReturnType<typeof setTimeout>);
  },
};

/**
 * A reporter that calls `send` on its first note and then at most once per
 * `intervalMs`. Typed notes merge into one snapshot per account; one held
 * back by the throttle goes out at the interval's end, so the last state is
 * never lost. `send` gets `undefined` while the run has noted nothing typed.
 */
export function throttledReporter(
  send: (reports: ImportProgressReport[] | undefined) => void,
  intervalMs: number = RUN_ACTIVITY_INTERVAL_MS,
  now: () => number = () => performance.now(),
  timer: { set(fn: () => void, ms: number): unknown; clear(h: unknown): void } = realTimer,
): ThrottledReporter {
  let last: number | null = null;
  let trailing: unknown = null;
  let pending = false;
  const snapshots = new Map<string | null, ImportProgress>();
  // Notes for an account whose step and record noun are not known yet, folded in when they are.
  const partials = new Map<string | null, ImportProgressNote>();
  const reports = (): ImportProgressReport[] | undefined =>
    snapshots.size === 0 ? undefined : [...snapshots].map(([accountId, progress]) => ({ accountId, progress }));
  const sendNow = (): void => {
    if (trailing !== null) timer.clear(trailing);
    trailing = null;
    pending = false;
    last = now();
    send(reports());
  };
  const report = ((note?: ImportProgressNote) => {
    if (note) {
      // A note deep in a provider client names no account: it is the run's, when the run has one.
      const only = snapshots.size === 1 ? [...snapshots.keys()][0]! : null;
      const key = note.accountId ?? only;
      const prev = snapshots.get(key);
      let combined = prev ? note : combineNotes(partials.get(key), note);
      // The run's first account also takes what was noted before any account was named.
      if (!prev && key !== null && snapshots.size === 0 && partials.has(null))
        combined = combineNotes(partials.get(null), combined);
      const merged = mergeImportProgress(prev, combined);
      if (merged) {
        snapshots.set(key, merged);
        partials.delete(key);
        if (key !== null && snapshots.size === 1) partials.delete(null);
        pending = true;
      } else partials.set(key, combined);
    }
    const at = now();
    if (last === null || at - last >= intervalMs) {
      sendNow();
      return;
    }
    if (pending && trailing === null) trailing = timer.set(sendNow, last + intervalMs - at);
  }) as ThrottledReporter;
  report.flush = () => {
    if (pending) sendNow();
  };
  return report;
}

/** Run `fn` as one source run: activity noted inside it, at any depth, goes to `report`. */
export function withRunActivity<T>(report: RunActivityReporter, fn: () => T): T {
  return current.run(report, fn);
}

/** The current run's reporter, to keep for callbacks that fire outside its async context. */
export function runActivityReporter(): RunActivityReporter {
  return current.getStore() ?? nothing;
}

/** Note that the current run made progress, optionally with what it has done so far. */
export function noteRunActivity(note?: ImportProgressNote): void {
  current.getStore()?.(note);
}
