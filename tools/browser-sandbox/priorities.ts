import type { PreviewHandlers } from '../../src/renderer/preview/bridge';
import {
  PRIORITY_LIMIT,
  PRIORITY_TEXT_MAX,
  type Priority,
  type PriorityQuadrant,
} from '../../src/shared/web/types/priorities';
import type { SandboxRuntime } from './runtime';

export const fixturePriorities: Priority[] = [
  ['pricing', 'Decide which features belong in the Q3 paid tier', 1],
  ['migration', 'Set a go/no-go gate for the migration rollout', 1],
  ['renewal', 'Resolve the renewal blocker before the customer review', 2],
  ['research', 'Review onboarding interviews with Design', 2],
].map(([key, text, quadrant], i) => ({
  id: 'sandbox-priority-' + key,
  text: String(text),
  quadrant: quadrant as PriorityQuadrant,
  rank: i % 2,
  textUpdatedAt: 0,
  todayMarkedAt: i === 0 ? 1 : null,
  groupPosition: i,
}));

export function priorityActions(runtime: SandboxRuntime): PreviewHandlers {
  const read = () => runtime.read('priorities', fixturePriorities);
  const context = () =>
    runtime.read('priorityContextSettings', { historyEnabled: false, includeSentReplies: false, modeRevision: 0 });
  function save(rows: Priority[]) {
    const ranks = [0, 0, 0, 0, 0];
    const sorted = rows.map((p) => ({ ...p, rank: ranks[p.quadrant]!++ }));
    const active = sorted
      .filter((p) => p.todayMarkedAt !== null || p.quadrant <= 2)
      .sort(
        (a, b) =>
          Number(b.todayMarkedAt !== null) - Number(a.todayMarkedAt !== null) ||
          a.quadrant - b.quadrant ||
          a.rank - b.rank,
      );
    const saved = runtime.write(
      'priorities',
      sorted.map((p) => ({
        ...p,
        groupPosition: active.some((a) => a.id === p.id) ? active.findIndex((a) => a.id === p.id) : null,
      })),
    );
    runtime.emit('onInboxLocalChanged', { sequence: Date.now(), kind: 'priorities', accountIds: [] });
    return saved;
  }
  return {
    listPriorities: () => ({ priorities: read(), dayPrompt: false }),
    addPriority: ({ text, quadrant }) => {
      const rows = read(),
        cleaned = text.trim();
      if (!cleaned) return { ok: false, reason: 'empty' };
      if (cleaned.length > PRIORITY_TEXT_MAX) return { ok: false, reason: 'too-long' };
      if (rows.length >= PRIORITY_LIMIT) return { ok: false, reason: 'limit' };
      const id = crypto.randomUUID();
      const saved = save([
        ...rows,
        { id, text: cleaned, quadrant, rank: 0, groupPosition: null, todayMarkedAt: null, textUpdatedAt: Date.now() },
      ]);
      return { ok: true, priority: saved.find((p) => p.id === id)! };
    },
    editPriorityText: ({ id, text }) => {
      if (!text.trim()) return { ok: false, reason: 'empty' };
      if (text.trim().length > PRIORITY_TEXT_MAX) return { ok: false, reason: 'too-long' };
      const rows = read(),
        p = rows.find((row) => row.id === id);
      if (!p) return { ok: false, reason: 'not-found' };
      p.text = text.trim();
      p.textUpdatedAt = Date.now();
      save(rows);
      return { ok: true, priority: p };
    },
    removePriority: ({ id }) => {
      save(read().filter((p) => p.id !== id));
      return { ok: true };
    },
    movePriority: ({ id, to }) => {
      const rows = read(),
        p = rows.find((row) => row.id === id);
      if (!p) return { ok: false, reason: 'not-found' };
      const target = rows.filter((row) => row.id !== id && row.quadrant === to.quadrant);
      target.splice(to.index, 0, { ...p, quadrant: to.quadrant });
      save([...rows.filter((row) => row.id !== id && row.quadrant !== to.quadrant), ...target]);
      return { ok: true };
    },
    setPriorityToday: ({ id, marked }) => {
      save(read().map((p) => (p.id === id ? { ...p, todayMarkedAt: marked ? Date.now() : null } : p)));
      return { ok: true };
    },
    clearPriorityTodayMarks: () => {
      save(read().map((p) => ({ ...p, todayMarkedAt: null })));
      return { ok: true };
    },
    answerPriorityDayPrompt: ({ choice }) => {
      if (choice === 'reset') save(read().map((p) => ({ ...p, todayMarkedAt: null })));
      return { ok: true };
    },
    getPriorityMatchingStatus: () => ({ state: 'idle' }),
    summarizeInboxPriorityRows: () => [],
    getInboxPriorityRowOriginal: () => null,
    getPriorityContextSettings: context,
    setPriorityContextSettings: (patch) => {
      const before = context();
      const next = {
        historyEnabled: patch.historyEnabled ?? before.historyEnabled,
        includeSentReplies: patch.includeSentReplies ?? before.includeSentReplies,
        modeRevision: before.modeRevision,
      };
      if (
        next.historyEnabled !== before.historyEnabled ||
        (next.historyEnabled && next.includeSentReplies !== before.includeSentReplies)
      ) {
        next.modeRevision++;
      }
      return runtime.write('priorityContextSettings', next);
    },
  };
}
