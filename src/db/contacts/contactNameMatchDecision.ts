import type { Db } from '../index';
import { ContactDecisionError, previewContactMerge, recordContactMerge } from './contactDecisions';
import { contactNameMatches, dismissContactNameMatch } from './contactNameMatches';

/** Recheck every member under one write lock. Nested pair writes use SQLite savepoints.
 * The worker discovers all profile folds from the committed merge pairs in settleContactDecision. */
export function recordContactNameMatchDecision(
  db: Db,
  choice: { contactId: string; revision: string; action: 'merge' | 'dismiss'; selected: string[] },
  now: number,
): boolean {
  try {
    return db
      .transaction(() => {
        const group = contactNameMatches(db, choice.contactId, { withCounts: false }).find(
          (entry) => entry.contactId === choice.contactId && entry.revision === choice.revision,
        );
        if (!group) return false;
        if (choice.action === 'dismiss') {
          if (choice.selected.length) return false;
          dismissContactNameMatch(db, group);
          return true;
        }
        const selected = group.candidates.filter((c) => choice.selected.includes(c.contactId));
        const first = selected[0];
        if (!first || selected.length < 2 || selected.length !== choice.selected.length) return false;
        for (const other of selected.slice(1)) {
          const { digest } = previewContactMerge(db, first.contactId, other.contactId);
          recordContactMerge(db, first.contactId, other.contactId, digest, now);
        }
        return true;
      })
      .immediate();
  } catch (error) {
    if (error instanceof ContactDecisionError) return false;
    throw error;
  }
}
