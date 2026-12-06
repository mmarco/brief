/**
 * The Priorities page's data (add-inbox-priorities D10): the priorities and the new-day prompt, and the writes. It reads
 * on mount and again on each Inbox change of kind `priorities` (a write from any window, or a matching batch). The view
 * is always the last saved state: a write never changes it, and the re-read after a saved write does. A refused or
 * failed write sets `error` (the refusal's reason, or the failure's code); the next write or a successful read clears
 * it. The actions and `retry` keep one identity for the life of the component.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { brief } from '../../lib/brief.js';
import type {
  Priority,
  PrioritiesView,
  PriorityQuadrant,
  PriorityWriteResult,
} from '../../../../shared/web/types/priorities';

export interface PrioritiesData {
  view: PrioritiesView | null;
  error: string | null;
  /** Reads the priorities again (the page's Retry after a failed read). */
  retry(): void;
  /**
   * Each action answers the write's result, or null when the request failed with an error (then `error` holds its
   * code). It never rejects.
   */
  add(quadrant: PriorityQuadrant, text: string): Promise<PriorityWriteResult<{ priority: Priority }> | null>;
  editText(id: string, text: string): Promise<PriorityWriteResult<{ priority: Priority }> | null>;
  remove(id: string): Promise<PriorityWriteResult | null>;
  move(id: string, to: { quadrant: PriorityQuadrant; index: number }): Promise<PriorityWriteResult | null>;
  setToday(id: string, marked: boolean): Promise<PriorityWriteResult | null>;
  clearToday(): Promise<PriorityWriteResult | null>;
  answerDayPrompt(choice: 'keep' | 'reset'): Promise<PriorityWriteResult | null>;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function usePriorities(): PrioritiesData {
  const [view, setView] = useState<PrioritiesView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  /** Only the newest read answers: an older reply that arrives late is dropped. */
  const readSeq = useRef(0);

  const read = useCallback((): void => {
    const seq = ++readSeq.current;
    void brief()
      .listPriorities()
      .then(
        (next) => {
          if (live.current && seq === readSeq.current) {
            setView(next);
            setError(null);
          }
        },
        (failure: unknown) => {
          if (live.current && seq === readSeq.current) setError(messageOf(failure));
        },
      );
  }, []);

  useEffect(() => {
    live.current = true;
    read();
    const off = brief().onInboxLocalChanged?.((change) => {
      if (change.kind === 'priorities') read();
    });
    return () => {
      live.current = false;
      off?.();
    };
  }, [read]);

  const write = useCallback(
    async <R extends PriorityWriteResult<object>>(request: () => Promise<R>): Promise<R | null> => {
      setError(null);
      try {
        const result = await request();
        if (!result.ok && live.current) setError(result.reason);
        return result;
      } catch (failure) {
        if (live.current) setError(messageOf(failure));
        return null;
      }
    },
    [],
  );

  const actions = useMemo(
    (): Omit<PrioritiesData, 'view' | 'error' | 'retry'> => ({
      add: (quadrant, text) => write(() => brief().addPriority({ quadrant, text })),
      editText: (id, text) => write(() => brief().editPriorityText({ id, text })),
      remove: (id) => write(() => brief().removePriority({ id })),
      move: (id, to) => write(() => brief().movePriority({ id, to })),
      setToday: (id, marked) => write(() => brief().setPriorityToday({ id, marked })),
      clearToday: () => write(() => brief().clearPriorityTodayMarks()),
      answerDayPrompt: (choice) => write(() => brief().answerPriorityDayPrompt({ choice })),
    }),
    [write],
  );

  return { view, error, retry: read, ...actions };
}
