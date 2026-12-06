/**
 * Contacts whose decision is saved but whose regrouping still runs in the background process (refactoring-roadmap-2026-10
 * D8). People and the Contact page show them as pending until the next Contacts change, which the regrouping announces
 * when it finishes.
 */
import { useSyncExternalStore } from 'react';
import { brief } from './brief.js';

let pendingDecisions: ReadonlySet<string> = new Set();
const pendingSubscribers = new Set<() => void>();
let pendingListening: unknown = null;
function setPendingDecisions(next: ReadonlySet<string>): void {
  pendingDecisions = next;
  for (const notify of pendingSubscribers) notify();
}
export function markContactDecisionPending(contactIds: readonly string[]): void {
  if (pendingListening !== brief() && brief().onSourceDataChanged) {
    brief().onSourceDataChanged((change) => {
      if ((!change || change.accountId === 'contacts') && pendingDecisions.size) setPendingDecisions(new Set());
    });
    pendingListening = brief();
  }
  setPendingDecisions(new Set([...pendingDecisions, ...contactIds]));
}
const subscribePending = (notify: () => void): (() => void) => {
  pendingSubscribers.add(notify);
  return () => pendingSubscribers.delete(notify);
};
/** The Contacts with a decision still regrouping. */
export function usePendingContactDecisions(): ReadonlySet<string> {
  return useSyncExternalStore(subscribePending, () => pendingDecisions);
}
