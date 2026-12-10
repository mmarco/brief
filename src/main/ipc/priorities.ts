/**
 * The Priorities page's main side (add-inbox-priorities D3, D9, D10): the list and the new-day prompt, the priorities
 * writes, and the matcher's status.
 *
 *   listPriorities        one reader read (`prioritiesView`) with main's local day, its start and main's clock
 *   writes                the owner in src/db/inbox/priorities.ts through writeWithoutHolding; a PriorityRejected
 *                         answers `{ ok: false, reason }`, any other failure throws as a code (readErrorCode)
 *   after a saved write   announce the Inbox change `priorities`; a text add or a text edit also tells the matcher,
 *                         which asks again only when it is told (D4). A move, a Today mark, Clear today's focus,
 *                         Remove and the prompt answer cause no request to the model
 *   matcher               its announce (at most once in 5 s, D9) becomes the same Inbox change; each status it
 *                         reports goes to every window as onPriorityMatchingStatus
 */
import type { Db } from '../../db/index';
import {
  addPriority,
  answerPriorityDayPrompt,
  clearTodayMarks,
  editPriorityText,
  movePriority,
  listPriorities,
  removePriority,
  setPriorityToday,
} from '../../db/inbox/priorities';
import { writeWithoutHolding } from '../../db/writeRetry';
import { startOfTodayLocal } from '../../shared/node/time';
import { PriorityRejected, type PriorityWriteResult } from '../../shared/web/types/priorities';
import type { PriorityMatcher } from '../priorities/priorityMatcher';
import type { PriorityRuntime } from '../priorities/priorityRuntime';
import { readErrorCode, type ReaderPort } from '../workers/reader-protocol';
import type { SendEvent } from './events';
import type { InboxLocalAnnouncer } from './inboxLocalAnnouncer';
import type { DomainHandlers } from './registry';

/** The requests this module answers, derived from its handler object (no hand-kept list). */
export type PrioritiesRequest = keyof ReturnType<typeof createPrioritiesIpc>;

export interface PrioritiesIpcDeps {
  db: () => Db | null | undefined;
  reader: () => ReaderPort;
  send: SendEvent;
  /** The Inbox-local change event, one sequence with the Inbox domain and exact-message stars. */
  announce: InboxLocalAnnouncer;
  /** Main's one priority runtime (src/main/priorities/priorityRuntime.ts). */
  runtime: Pick<PriorityRuntime, 'status' | 'onStatus' | 'onAnnounce'> & {
    summaries: Pick<PriorityRuntime['summaries'], 'summarize'>;
    matcher: Pick<PriorityMatcher, 'notifyChange'>;
  };
  /** Main's clock; tests set it. */
  now?: () => number;
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** The local civil day of `now` in the machine's zone (YYYY-MM-DD) and the instant it starts. */
export function localDay(now: number): { day: string; startOfDay: number } {
  const date = new Date(now);
  return {
    day: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    startOfDay: startOfTodayLocal(now),
  };
}

export function createPrioritiesIpc(deps: PrioritiesIpcDeps) {
  const now = deps.now ?? Date.now;
  const need = (): Db => {
    const db = deps.db();
    if (!db) throw new Error('priorities-unavailable');
    return db;
  };
  /** Every failure reaches the window as a code (readErrorCode), never a message that could carry priority text. */
  const safe = async <T>(work: () => T | Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      throw new Error(readErrorCode(error));
    }
  };
  /**
   * One priorities write through main's write path. A refusal answers with its reason and announces nothing; a saved
   * write announces `priorities` and, for a new or changed text, tells the matcher.
   */
  const write = <T extends object>(change: (db: Db, at: number) => T): Promise<PriorityWriteResult<T>> =>
    safe(async (): Promise<PriorityWriteResult<T>> => {
      const db = need();
      let saved: T;
      let rankingChanged = false;
      const activeTexts = () =>
        JSON.stringify(
          listPriorities(db)
            .filter((p) => p.groupPosition !== null)
            .map((p) => [p.id, p.textUpdatedAt, p.text])
            .sort(),
        );
      try {
        saved = await writeWithoutHolding(db, () => {
          const before = activeTexts();
          const result = change(db, now());
          rankingChanged = activeTexts() !== before;
          return result;
        });
      } catch (error) {
        if (error instanceof PriorityRejected) return { ok: false, reason: error.reason };
        throw error;
      }
      deps.announce('priorities');
      if (rankingChanged) deps.runtime.matcher.notifyChange();
      return { ok: true, ...saved };
    });

  // Subscribed once, for the life of main's handlers.
  deps.runtime.onAnnounce(() => deps.announce('priorities'));
  deps.runtime.onStatus((status) => deps.send('onPriorityMatchingStatus', status));

  return {
    listPriorities: () =>
      safe(() => {
        need();
        const at = now();
        const { day, startOfDay } = localDay(at);
        return deps.reader().read('prioritiesView', day, startOfDay, at);
      }),
    addPriority: (_e, { quadrant, text }) => write((db, at) => ({ priority: addPriority(db, quadrant, text, at) })),
    editPriorityText: (_e, { id, text }) => write((db, at) => ({ priority: editPriorityText(db, id, text, at) })),
    removePriority: (_e, { id }) =>
      write((db, at) => {
        removePriority(db, id, at);
        return {};
      }),
    movePriority: (_e, { id, to }) =>
      write((db, at) => {
        movePriority(db, id, to, at);
        return {};
      }),
    setPriorityToday: (_e, { id, marked }) =>
      write((db, at) => {
        setPriorityToday(db, id, marked, at);
        return {};
      }),
    clearPriorityTodayMarks: () =>
      write((db, at) => {
        clearTodayMarks(db, at);
        return {};
      }),
    answerPriorityDayPrompt: (_e, { choice }) =>
      write((db, at) => {
        answerPriorityDayPrompt(db, choice, localDay(at).day, at);
        return {};
      }),
    getPriorityMatchingStatus: () => deps.runtime.status(),
    summarizeInboxPriorityRows: (_e, request, generation, priorityId, excludeIds) =>
      safe(() => deps.runtime.summaries.summarize(request, generation, priorityId, excludeIds)),
  } satisfies DomainHandlers;
}
