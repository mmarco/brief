import { useCallback, useEffect, useRef } from 'react';
import { brief } from '../lib/brief.js';
import { createPositionStore, useCursorPages, useSavedPosition, type CursorPages } from '../lib/useCursorPages';
import { useSourceDataChanged } from '../lib/useSourceDataChanged';
import type { ChatLocalChange, ChatReadJob } from '../../../shared/web/chat';

const positions = createPositionStore(32);
/** A Mark read job still moving: its last report re-reads, not each step. */
const moving = (job: ChatReadJob | undefined): boolean => !!job && /preparing|running/.test(job.state);

/**
 * Cursor pages over one Inbox list read (Starred, Drafts & Sent; consolidate-inbox-filters): pages of the
 * read's own size under its server bound, Back restoring the page per history entry. Page 1 re-reads quietly (a
 * later page turns stale) when stored records change, when a Brief star or a Mark all read job settles (Inbox
 * changes), and when a Chat change of one of `chatKinds` arrives or a Mark read job settles: a chat's Brief star
 * is its Chat Favorite, and the Chat rail announces only a Chat change. Other Chat changes (a draft saved, a
 * follow) move nothing in the list, so they never turn a later page stale.
 */
export function useInboxListPages<T, M>(input: {
  key: string;
  enabled: boolean;
  historyKey: string;
  visit: string;
  /** The Chat changes that move this list; Starred's are Favorites (the default). */
  chatKinds?: readonly ChatLocalChange['kind'][];
  /** Drafts also move when private mail preparation is saved, discarded or resumed. */
  composeChanges?: boolean;
  read(
    cursor: string | null,
    lane?: 'foreground' | 'background',
  ): Promise<{ items: T[]; nextCursor: string | null; meta: M }>;
}): CursorPages<T, M> & { remember(id: string): void } {
  const { key, enabled, historyKey, visit } = input;
  const chatKinds = (input.chatKinds ?? ['favorites']).join(',');
  const composeChanges = input.composeChanges ?? false;
  const read = useRef(input.read);
  read.current = input.read;
  const slot = `${historyKey}|${key}`;
  const pages = useCursorPages<T, M>({
    key: `${key}|${visit}`,
    read: useCallback(
      (cursor: string | null, lane: 'foreground' | 'background' = 'foreground') => read.current(cursor, lane),
      [],
    ),
    enabled,
    restore: positions.get(slot),
  });
  const saved = useSavedPosition(positions, slot, pages, enabled);
  const changed = useRef(pages.changed);
  changed.current = pages.changed;
  const live = useRef(enabled);
  live.current = enabled;
  const reread = useCallback(() => {
    if (live.current) changed.current();
  }, []);
  useSourceDataChanged(reread);
  useEffect(() => {
    const offInbox = brief().onInboxLocalChanged?.((change) => {
      if (change.kind !== 'inbox-navigation' && !moving(change.readJob)) reread();
    });
    const offChat = brief().onChatLocalChanged?.((change) => {
      const settledJob = !!change.readJob && !moving(change.readJob);
      if (settledJob || (!change.readJob && chatKinds.split(',').includes(change.kind))) reread();
    });
    const offCompose = composeChanges ? brief().onComposeStatus?.(() => reread()) : undefined;
    return () => {
      offInbox?.();
      offChat?.();
      offCompose?.();
    };
  }, [reread, chatKinds, composeChanges]);
  return { ...pages, remember: saved.remember };
}
