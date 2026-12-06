/**
 * The count of People decisions that wait (restructure-people-three-tabs D8), read once for the whole window. The
 * sidebar People item and the Review tab show it, and a fresh People visit opens Review only when the cached count is
 * known and more than 0. The owner (AppShell) re-reads it on the changes that can move it.
 */
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { PeopleReviewCounts } from '../../../shared/web/peopleReview';
import { brief } from './brief.js';
import { useSourceDataChanged } from './useSourceDataChanged.js';

let cached: PeopleReviewCounts | null = null;
let ticket = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Read the counts again; a failed read keeps the last known value. */
export function refreshPeopleReviewCount(lane: 'foreground' | 'background' = 'background'): void {
  // A test double of brief() without the request reads as no count.
  if (typeof brief().peopleReviewCounts !== 'function') return;
  const mine = ++ticket;
  void brief(lane)
    .peopleReviewCounts()
    .then(
      (next) => {
        if (mine !== ticket) return;
        cached = next;
        for (const listener of listeners) listener();
      },
      () => undefined,
    );
}

/** The cached counts, or null while they are not known. */
export function usePeopleReviewCount(): PeopleReviewCounts | null {
  return useSyncExternalStore(subscribe, () => cached);
}

/** Mounted once, in the app shell. */
export function usePeopleReviewCountOwner(): void {
  useEffect(() => refreshPeopleReviewCount(), []);
  useSourceDataChanged(useCallback(() => refreshPeopleReviewCount(), []));
}

/** Test-only: forget the cached counts. */
export function resetPeopleReviewCountForTest(): void {
  cached = null;
  ticket++;
}
