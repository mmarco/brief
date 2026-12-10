/**
 * The Priorities page (add-inbox-priorities): sample priorities in all four quadrants, no new-day prompt, and a
 * matcher with nothing to do. Writes succeed and change nothing, as every preview write does.
 */
import type { PreviewHandlers } from '../bridge.js';
import type { Priority, PriorityQuadrant } from '../../../shared/web/types/priorities.js';
import { DAY, HOUR, NOW } from './cast.js';

const priority = (
  id: string,
  quadrant: PriorityQuadrant,
  rank: number,
  text: string,
  groupPosition: number | null,
  todayMarkedAt: number | null = null,
): Priority => ({
  id: `preview-priority-${id}`,
  quadrant,
  rank,
  text,
  textUpdatedAt: NOW - 3 * DAY,
  todayMarkedAt,
  groupPosition,
});

// Group positions follow the owner's rule (D5): Today marks first, then quadrant 1, then quadrant 2.
export const PRIORITIES: Priority[] = [
  priority('offsite', 1, 0, 'Plan the team offsite', 0, NOW - 2 * HOUR),
  priority('contract', 1, 1, 'Sign the supplier contract', 1),
  priority('budget', 2, 0, 'Review the Q1 budget', 2),
  priority('hiring', 2, 1, 'Draft the hiring plan', 3),
  priority('venue', 3, 0, 'Book the venue walkthrough', null),
  priority('photos', 4, 0, 'Sort the shared photo folder', null),
];

export const priorityHandlers: PreviewHandlers = {
  listPriorities: () => ({ priorities: PRIORITIES, dayPrompt: false }),
  addPriority: ({ quadrant, text }) => ({
    ok: true,
    priority: priority('new', quadrant, PRIORITIES.filter((p) => p.quadrant === quadrant).length, text.trim(), null),
  }),
  editPriorityText: ({ id, text }) => {
    const found = PRIORITIES.find((p) => p.id === id);
    return found
      ? { ok: true, priority: { ...found, text: text.trim(), textUpdatedAt: NOW } }
      : { ok: false, reason: 'not-found' };
  },
  removePriority: () => ({ ok: true }),
  movePriority: () => ({ ok: true }),
  setPriorityToday: () => ({ ok: true }),
  clearPriorityTodayMarks: () => ({ ok: true }),
  answerPriorityDayPrompt: () => ({ ok: true }),
  getPriorityMatchingStatus: () => ({ state: 'idle' }),
  summarizeInboxPriorityRows: () => [],
  getInboxPriorityRowOriginal: () => null,
};
