/**
 * Which messages of a Contact's conversation are expanded, and the whole text
 * read for each one cut off at its excerpt ("Show more"). Kept per record here,
 * outside the rows: the list mounts and unmounts rows as they scroll, and each
 * message's state belongs to that message alone. Another Contact, filter or
 * decision (`scope`) starts over.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigationVisitStore } from './navigationHistoryContext.js';

export type FullText = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; text: string };
export interface ExpandedMessages {
  isExpanded(recordId: string): boolean;
  full(recordId: string): FullText | undefined;
  /** Expands or collapses one message; expanding reads its whole text once through `load`. */
  toggle(recordId: string, load: (() => Promise<string | null>) | undefined): void;
}

interface State {
  scope: string;
  visitId: string | undefined;
  expanded: ReadonlySet<string>;
  full: ReadonlyMap<string, FullText>;
}
const empty = (scope: string, visitId?: string, ids: readonly string[] = []): State => ({
  scope,
  visitId,
  expanded: new Set(ids),
  full: new Map(),
});

export function useExpandedMessages(
  scope: string,
  visitId?: string,
  restoreText?: (recordId: string) => Promise<string | null>,
): ExpandedMessages {
  const visits = useNavigationVisitStore();
  const restoredIds = (): string[] => (visitId ? (visits.get<string[]>(visitId, `expanded:${scope}`) ?? []) : []);
  const [state, setState] = useState(() => empty(scope, visitId, restoredIds()));
  // A new scope starts over, worked out while rendering so no row sees the old one.
  let current = state;
  if (state.scope !== scope || state.visitId !== visitId) {
    current = empty(scope, visitId, restoredIds());
    setState(current);
  }
  const latest = useRef(current);
  latest.current = current;

  useEffect(() => {
    if (!visitId || !restoreText) return;
    const ids = visits.get<string[]>(visitId, `expanded:${scope}`) ?? [];
    let active = true;
    for (const recordId of ids) {
      setState((s) =>
        s.scope === scope && s.visitId === visitId
          ? { ...s, full: new Map(s.full).set(recordId, { state: 'loading' }) }
          : s,
      );
      void restoreText(recordId).then(
        (text) => {
          if (active)
            setState((s) =>
              s.scope === scope && s.visitId === visitId
                ? {
                    ...s,
                    full: new Map(s.full).set(recordId, text === null ? { state: 'failed' } : { state: 'ready', text }),
                  }
                : s,
            );
        },
        () => {
          if (active)
            setState((s) =>
              s.scope === scope && s.visitId === visitId
                ? { ...s, full: new Map(s.full).set(recordId, { state: 'failed' }) }
                : s,
            );
        },
      );
    }
    return () => {
      active = false;
    };
  }, [scope, visitId, restoreText, visits]);

  const toggle = useCallback(
    (recordId: string, load: (() => Promise<string | null>) | undefined) => {
      const at = latest.current;
      const opening = !at.expanded.has(recordId);
      const known = at.full.get(recordId);
      const read = opening && load && (!known || known.state === 'failed');
      const retained = new Set(at.expanded);
      if (opening) retained.add(recordId);
      else retained.delete(recordId);
      if (at.visitId) visits.set(at.visitId, `expanded:${at.scope}`, [...retained]);
      setState((s) => {
        if (s.scope !== at.scope || s.visitId !== at.visitId) return s;
        const expanded = new Set(s.expanded);
        if (opening) expanded.add(recordId);
        else expanded.delete(recordId);
        const full = read ? new Map(s.full).set(recordId, { state: 'loading' }) : s.full;
        return { ...s, expanded, full };
      });
      if (!read) return;
      const settle = (value: FullText) =>
        setState((s) =>
          s.scope === at.scope && s.visitId === at.visitId ? { ...s, full: new Map(s.full).set(recordId, value) } : s,
        );
      load().then(
        (text) => settle(text === null ? { state: 'failed' } : { state: 'ready', text }),
        () => settle({ state: 'failed' }),
      );
    },
    [visits],
  );

  return {
    isExpanded: (recordId) => current.expanded.has(recordId),
    full: (recordId) => current.full.get(recordId),
    toggle,
  };
}
