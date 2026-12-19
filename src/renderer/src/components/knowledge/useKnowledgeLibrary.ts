import { useCallback, useEffect, useRef, useState } from 'react';
import type { KnowledgeListRequest, KnowledgePage, KnowledgeSource } from '../../../../shared/web/knowledge';
import { brief } from '../../lib/brief';
import { useSourceDataChanged } from '../../lib/useSourceDataChanged';

/** Keep a completed page visible while the same authorized query refreshes. */
export function useKnowledgeUpdates(accountMode: string) {
  const [revision, setRevision] = useState(0);
  const [access, setAccess] = useState(0);
  const [catalog, setCatalog] = useState<{ scope: string; items: KnowledgeSource[]; failed: boolean }>();
  const scope = JSON.stringify([accountMode, access]);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const first = useRef(0);
  const cancel = useCallback(() => {
    clearTimeout(timer.current);
    first.current = 0;
  }, []);
  const refresh = useCallback(() => {
    cancel();
    setRevision((v) => v + 1);
  }, [cancel]);
  const schedule = useCallback(() => {
    first.current ||= Date.now();
    clearTimeout(timer.current);
    timer.current = setTimeout(refresh, Math.min(200, Math.max(0, 1000 - (Date.now() - first.current))));
  }, [refresh]);
  useEffect(() => cancel, [cancel, scope]);
  useSourceDataChanged(
    useCallback(
      (event) => {
        if (event.removal) {
          setAccess((v) => v + 1);
          refresh();
        } else schedule();
      },
      [refresh, schedule],
    ),
  );
  useEffect(() => brief().onInboxLocalChanged?.(schedule), [schedule]);
  useEffect(() => {
    let active = true;
    void brief('background')
      .knowledgeSources()
      .then(
        (items) => {
          if (active) setCatalog({ scope, items, failed: false });
        },
        () => {
          if (active) setCatalog((old) => ({ scope, items: old?.scope === scope ? old.items : [], failed: true }));
        },
      );
    return () => {
      active = false;
    };
  }, [scope, revision]);
  return { scope, revision, refresh, catalog: catalog?.scope === scope ? catalog : undefined };
}

async function restoreCursors(request: KnowledgeListRequest, index: number, current: () => boolean) {
  const cursors = [''];
  while (cursors.length <= index) {
    const previous = await brief().listKnowledge({ ...request, cursor: cursors.at(-1) || undefined });
    if (!current() || !previous.nextCursor || previous.nextCursor === request.cursor) break;
    cursors.push(previous.nextCursor);
  }
  return cursors;
}

interface KnowledgeQuery {
  request: KnowledgeListRequest;
  requestKey: string;
  scope: string;
  revision: number;
  ready: boolean;
  index: number;
  resetPaging(cursors: string[]): void;
}
export function useKnowledgeResults({
  request,
  requestKey,
  scope,
  revision,
  ready,
  index,
  resetPaging,
}: KnowledgeQuery) {
  const [state, setState] = useState<{ scope: string; key: string; result: KnowledgePage }>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const reset = useRef(resetPaging);
  reset.current = resetPaging;
  const active = useRef<{ key: string; again: boolean }>();
  const [again, setAgain] = useState(0);
  useEffect(() => {
    if (!ready) {
      active.current = undefined;
      return;
    }
    if (active.current?.key === requestKey) {
      active.current.again = true;
      return;
    }
    const run = { key: requestKey, again: false };
    active.current = run;
    setBusy(true);
    setError('');
    void brief()
      .listKnowledge(request)
      .then(
        (result) => {
          if (active.current === run) setState({ scope, key: requestKey, result });
        },
        async (failure) => {
          if (active.current !== run) return;
          if (!request.cursor || !/invalid-(?:knowledge-(?:scope|cursor)|cursor)/.test(String(failure))) {
            setError('Could not load Knowledge. Retry.');
            return;
          }
          // A local revision changes the cursor stamp. Rebuild only the path to this page.
          try {
            const cursors = await restoreCursors(request, index, () => active.current === run);
            if (active.current === run) reset.current(cursors);
          } catch {
            if (active.current === run) setError('Could not refresh this page.');
          }
        },
      )
      .finally(() => {
        if (active.current !== run) return;
        active.current = undefined;
        setBusy(false);
        if (run.again) setAgain((v) => v + 1);
      });
  }, [requestKey, revision, ready, again]);
  useEffect(
    () => () => {
      active.current = undefined;
    },
    [],
  );
  const page = state?.scope === scope ? state.result : null;
  return { page, loading: busy || !ready || (!error && state?.key !== requestKey), error };
}
