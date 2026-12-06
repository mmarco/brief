/**
 * The user's groups and their levels (add-contact-management), read once per
 * mount and again after any Contacts change (a group, a member, a level).
 * `error` keeps People usable A–Z when the groups cannot be read.
 */
import { brief } from './brief.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ContactGroupsView } from '../../../shared/web/contactManagement';
import { useSourceDataChanged } from './useSourceDataChanged';

export interface ContactGroupsState {
  view: ContactGroupsView | null;
  error: string | null;
  reload(): void;
  more(): void;
  loadingMore: boolean;
}

export function useContactGroups(): ContactGroupsState {
  const [view, setView] = useState<ContactGroupsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  const revision = useRef(0);
  const readLane = useRef<'foreground' | 'background'>('foreground');
  const [loadingMore, setLoadingMore] = useState(false);
  const reload = useCallback((lane: 'foreground' | 'background' = 'foreground') => {
    readLane.current = lane;
    revision.current++;
    setLoadingMore(false);
    setGeneration((n) => n + 1);
  }, []);
  const more = useCallback(() => {
    if (!view?.nextCursor || loadingMore) return;
    const ticket = revision.current;
    setLoadingMore(true);
    void brief()
      .listContactGroups({ cursor: view.nextCursor })
      .then(
        (next) => {
          if (ticket !== revision.current) return;
          setView((previous) => (previous ? { ...next, groups: [...previous.groups, ...next.groups] } : next));
          setError(null);
          setLoadingMore(false);
        },
        (err: unknown) => {
          if (ticket === revision.current) {
            setError(err instanceof Error ? err.message : String(err));
            setLoadingMore(false);
          }
        },
      );
  }, [view, loadingMore]);
  useEffect(() => {
    let live = true;
    // A test double of brief() without the request reads as no groups.
    if (typeof brief().listContactGroups !== 'function') return;
    brief(readLane.current === 'background' && view ? 'background' : 'foreground')
      .listContactGroups()
      .then(
        (next) => {
          if (live) {
            setView(next);
            setError(null);
          }
        },
        (err: unknown) => {
          if (live) setError(err instanceof Error ? err.message : String(err));
        },
      );
    return () => {
      live = false;
      revision.current++;
    };
  }, [generation]);
  useSourceDataChanged(useCallback(() => reload('background'), [reload]));
  return { view, error, reload, more, loadingMore };
}
