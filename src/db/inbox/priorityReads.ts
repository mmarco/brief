/**
 * Priority reads for the reader (add-inbox-priorities D3, D4, D10, src/db/readerReads.ts), never on main's write
 * connection. Main sends its clock. The matcher's reads are background work, so each is a `count` and waits behind the
 * window's pages. The Priorities page's view is a `page`.
 */
import type { Db } from '../index';
import { count, page, type ReaderReads } from '../readerReads';
import type { PrioritiesView } from '../../shared/web/types/priorities';
import {
  countPriorityWork,
  missingPriorityWork,
  priorityRankingCorpus,
  priorityRankingFence,
  priorityInputs,
  priorityEvidencePage,
  preparePriorityInput,
  priorityMatchText,
  readRankedDecisionCache,
  readRankedRankingCache,
} from './priorityAnswers';
import { listPriorities, priorityDayPrompt, priorityState } from './priorities';
import { hasCountedDoneBefore } from './priorityDone';

/**
 * The Priorities page's list and its new-day prompt (D10) on `day` (main's local civil day, YYYY-MM-DD) that starts at
 * `startOfDay`. The prompt is hidden once it is answered on `day`. Otherwise it shows when a Today mark
 * (priorityDayPrompt) or a counted Done (hasCountedDoneBefore) is older than the start of the day.
 */
export function prioritiesView(db: Db, day: string, startOfDay: number, now: number): PrioritiesView {
  const priorities = listPriorities(db);
  const dayPrompt =
    priorityState(db).promptDay !== day &&
    (priorityDayPrompt(db, day, startOfDay) || hasCountedDoneBefore(db, startOfDay, now));
  return { priorities, dayPrompt };
}

export const priorityReads = {
  priorityRankingCorpus: count(priorityRankingCorpus),
  priorityRankingFence: count(priorityRankingFence),
  priorityRankingCache: count(readRankedRankingCache),
  priorityDecisionCache: count(readRankedDecisionCache),
  priorityInputs: count(priorityInputs),
  missingPriorityWork: count((db: Db, now: number, limit: number) => missingPriorityWork(db, now, limit)),
  countPriorityWork: count((db: Db, now: number) => countPriorityWork(db, now)),
  priorityMatchText: count((db: Db, recordId: string, now: number) => priorityMatchText(db, recordId, now)),
  priorityEvidencePage: count(priorityEvidencePage),
  preparePriorityInput: count(preparePriorityInput),
  prioritiesView: page(prioritiesView),
} satisfies ReaderReads;
