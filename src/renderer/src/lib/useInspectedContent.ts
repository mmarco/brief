import { brief } from './brief.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { InboxTargetRequest } from '../../../shared/web/inboxConversations';
import type { InspectionDetail } from '../../../shared/web/sourceInspection';
import type { AttachmentAction } from '../components/content-detail/SourceDetailView';
import { transfersInFlight } from '../components/content-detail/SourceDetailView';
import { freshInboxRead } from '../hooks/useInboxConversationPages';
import { useConnectorStatusChanged } from './useConnectorStatusChanged';
import { useSourceDataChanged } from './useSourceDataChanged';
import { purgeReaches, useSourceEvidencePurged } from './sourceEvidencePurge';

interface InspectionState {
  selection: string | null;
  mode: 'content' | 'inbox' | 'prioritized';
  detail: InspectionDetail | null;
  loading: boolean;
  error: string;
  outside: boolean;
  /** The selection was Deleted from Brief while open (onSourceEvidencePurged): its content is gone from the view. */
  purged: boolean;
}

export interface InspectedContentState {
  detail: InspectionDetail | null;
  loading: boolean;
  error: string;
  outside: boolean;
  purged: boolean;
  refresh: () => Promise<void>;
  attachmentAction: (attachmentId: string, action: AttachmentAction) => Promise<void>;
  openExternal: (uri: string) => Promise<void>;
}

/** Owns the live reader for both a route and an embedded selection. */
export function useInspectedContent(
  id: string | null | undefined,
  mode: 'content' | 'inbox' | 'prioritized' = 'content',
  inboxRequest?: InboxTargetRequest,
  loader?: (recordId: string, lane?: 'foreground' | 'background') => Promise<InspectionDetail | null>,
): InspectedContentState {
  const selectedId = id || null;
  const inboxKey = JSON.stringify(inboxRequest ?? null);
  const selection = useRef(selectedId);
  selection.current = selectedId;
  const generation = useRef(0);
  const request = useRef(0);
  const mounted = useRef(false);
  const currentDetail = useRef<InspectionDetail | null>(null);
  const currentOutside = useRef(false);
  const usableResult = useRef(false);
  const inFlight = useRef(false);
  const pendingRevalidation = useRef(false);
  const pendingSourceChanges = useRef<Set<string>>(new Set());
  const [state, setState] = useState<InspectionState>({
    selection: null,
    mode,
    detail: null,
    loading: !!selectedId,
    error: '',
    outside: false,
    purged: false,
  });

  const isCurrent = useCallback(
    (readId: string, readGeneration: number): boolean =>
      mounted.current && selection.current === readId && generation.current === readGeneration,
    [],
  );

  const read = useCallback(
    async (readId: string, readGeneration: number, lane: 'foreground' | 'background' = 'foreground'): Promise<void> => {
      const ticket = ++request.current;
      inFlight.current = true;
      const reader = lane === 'background' ? brief('background') : brief();
      try {
        const result =
          inboxRequest || loader
            ? null
            : mode === 'prioritized'
              ? await reader.inspectInboxContent(readId, 'prioritized')
              : mode === 'inbox'
                ? await reader.inspectInboxContent(readId)
                : null;
        const detail = loader
          ? await loader(readId, lane)
          : inboxRequest
            ? await freshInboxRead(() => reader.inspectInboxContext(JSON.parse(inboxKey) as InboxTargetRequest))
            : mode !== 'content'
              ? result?.state === 'available'
                ? result.detail
                : null
              : await reader.inspectContent(readId);
        const outside = result?.state === 'outside';
        if (!isCurrent(readId, readGeneration) || ticket !== request.current) return;
        currentDetail.current = detail;
        currentOutside.current = outside;
        usableResult.current = detail !== null || outside;
        setState((previous) => ({
          selection: readId,
          mode,
          detail,
          loading: false,
          error: '',
          outside,
          // A purged selection stays purged: no later read can bring its content back.
          purged: previous.selection === readId && previous.purged && detail === null,
        }));
      } catch (error) {
        if (!isCurrent(readId, readGeneration) || ticket !== request.current) return;
        setState((previous) => ({
          ...previous,
          loading: false,
          error:
            inboxRequest || loader
              ? 'Could not load this email. Retry or review its source in Settings.'
              : String(error),
        }));
      } finally {
        if (isCurrent(readId, readGeneration) && ticket === request.current) {
          inFlight.current = false;
          const sourceChanged = [...pendingSourceChanges.current].some(
            (accountId) =>
              (currentDetail.current !== null &&
                (currentDetail.current.accountId === accountId || accountId === 'contacts')) ||
              (mode !== 'content' && currentOutside.current && (accountId !== 'contacts' || mode === 'prioritized')) ||
              !usableResult.current,
          );
          pendingSourceChanges.current.clear();
          if (sourceChanged) pendingRevalidation.current = true;
          if (pendingRevalidation.current) {
            pendingRevalidation.current = false;
            void read(readId, readGeneration, usableResult.current ? 'background' : 'foreground');
          }
        }
      }
    },
    [isCurrent, mode, inboxKey, loader],
  );

  useEffect(() => {
    mounted.current = true;
    const readGeneration = ++generation.current;
    ++request.current;
    currentDetail.current = null;
    currentOutside.current = false;
    usableResult.current = false;
    inFlight.current = false;
    pendingRevalidation.current = false;
    pendingSourceChanges.current.clear();
    setState({
      selection: selectedId,
      mode,
      detail: null,
      loading: !!selectedId,
      error: '',
      outside: false,
      purged: false,
    });
    if (selectedId) void read(selectedId, readGeneration);
    return () => {
      ++generation.current;
      mounted.current = false;
    };
  }, [selectedId, read]);

  const refresh = useCallback(
    async (lane: 'foreground' | 'background' = 'foreground'): Promise<void> => {
      const readId = selection.current;
      if (readId && mounted.current) await read(readId, generation.current, lane);
    },
    [read],
  );

  const attachmentAction = useCallback(
    async (attachmentId: string, action: AttachmentAction): Promise<void> => {
      const readId = selection.current;
      const readGeneration = generation.current;
      if (!readId || !mounted.current) return;
      if ((action === 'retry' || action === 'fetch') && currentDetail.current?.enabled === false) return;
      try {
        if (action === 'save-copy') await brief().saveSourceFileCopy(attachmentId);
        else await brief().attachmentAction(attachmentId, action);
        if (isCurrent(readId, readGeneration)) await read(readId, readGeneration);
      } catch (error) {
        if (isCurrent(readId, readGeneration)) setState((previous) => ({ ...previous, error: String(error) }));
      }
    },
    [isCurrent, read],
  );

  const openExternal = useCallback(
    async (uri: string): Promise<void> => {
      const readId = selection.current;
      const readGeneration = generation.current;
      if (!readId || !mounted.current) return;
      try {
        await brief().openExternal(uri);
      } catch (error) {
        if (isCurrent(readId, readGeneration)) setState((previous) => ({ ...previous, error: String(error) }));
      }
    },
    [isCurrent],
  );

  useConnectorStatusChanged(
    useCallback(() => {
      if (!usableResult.current && inFlight.current) {
        pendingRevalidation.current = true;
        return;
      }
      void refresh(usableResult.current ? 'background' : 'foreground');
    }, [refresh]),
  );
  useSourceDataChanged(
    useCallback(
      (change) => {
        if (inFlight.current) {
          pendingSourceChanges.current.add(change.accountId);
          return;
        }
        const detail = currentDetail.current;
        // A Contact decision ('contacts') renames the parties the reader shows.
        if (
          detail?.id === selection.current &&
          (detail.accountId === change.accountId || change.accountId === 'contacts')
        )
          void refresh(usableResult.current ? 'background' : 'foreground');
        // An outside-Inbox result has no detail or account to match. Recheck it when
        // any source commits so a moved-back item becomes readable without navigation.
        else if (
          mode !== 'content' &&
          state.selection === selection.current &&
          state.outside &&
          (change.accountId !== 'contacts' || mode === 'prioritized')
        )
          void refresh(usableResult.current ? 'background' : 'foreground');
      },
      [mode, refresh, state.selection, state.outside],
    ),
  );

  // Delete from Brief accepted in any window: drop the loaded content at once (a read already in flight is
  // discarded), then re-read, which finds nothing to show.
  useSourceEvidencePurged((change) => {
    const readId = selection.current;
    if (!readId || !mounted.current) return;
    const detail = currentDetail.current;
    if (!purgeReaches(change, readId, detail?.id === readId ? detail.accountId : null)) return;
    ++request.current;
    inFlight.current = false;
    currentDetail.current = null;
    usableResult.current = false;
    setState((previous) => ({ ...previous, selection: readId, detail: null, loading: false, error: '', purged: true }));
    void read(readId, generation.current, 'background');
  });

  const polling = state.selection === selectedId && state.detail !== null && transfersInFlight(state.detail);
  useEffect(() => {
    if (!selectedId || !polling) return;
    let active = true;
    let inFlight = false;
    const timer = setInterval(() => {
      if (!active || inFlight) return;
      inFlight = true;
      void read(selectedId, generation.current, 'background').finally(() => {
        inFlight = false;
      });
    }, 1500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [selectedId, polling, read]);

  // Mask the previous selection during the render before its effect resets state.
  const visible =
    state.selection === selectedId && state.mode === mode
      ? state
      : { detail: null, loading: !!selectedId, error: '', outside: false, purged: false };
  return {
    detail: visible.detail,
    loading: visible.loading,
    error: visible.error,
    outside: visible.outside,
    purged: visible.purged,
    refresh,
    attachmentAction,
    openExternal,
  };
}
