import { brief } from './brief.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CHAT_WINDOW_SIZE,
  type ChatHistory,
  type ChatHistoryRequest,
  type ChatMessage,
} from '../../../shared/web/chat';
import { useChatState } from './chatState';
import { useNavigationVisitStore } from './navigationHistoryContext.js';
export interface HistoryWindow {
  key: string;
  history: ChatHistory | null;
  firstIndex: number;
  focusId: string | null;
  viewportOffset?: number;
  loading: boolean;
  busy: boolean;
  error: string;
  arrivals: boolean;
}
interface CachedWindow {
  history: ChatHistory;
  firstIndex: number;
  focusId: string | null;
  visitId: string | undefined;
}
interface VisitHistory {
  ids: string[];
  olderCursor: string | null;
  newerCursor: string | null;
  firstIndex: number;
  focusId: string | null;
  viewportOffset?: number;
}
// Transient, bounded Back navigation memory. Bodies never enter browser storage.
const windows = new Map<string, CachedWindow>();
export function clearChatHistoryWindows(): void {
  windows.clear();
}
export function mergeChatMessages(older: ChatMessage[], newer: ChatMessage[]): ChatMessage[] {
  const byId = new Map(older.map((m) => [m.id, m]));
  for (const m of newer) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) =>
    a.order === b.order
      ? a.id < b.id
        ? -1
        : a.id > b.id
          ? 1
          : 0
      : a.conversation.source === 'slack'
        ? a.order.localeCompare(b.order)
        : Number(a.order) - Number(b.order),
  );
}
export function useChatHistory(
  request: ChatHistoryRequest,
  visitId?: string,
): HistoryWindow & {
  load: (direction: 'older' | 'newer') => Promise<void>;
  refresh: () => Promise<void>;
  focus: (id: string, viewportOffset?: number) => void;
} {
  const visits = useNavigationVisitStore();
  const { revision } = useChatState(),
    // Around-record navigation within one visit changes the selected target,
    // not the loaded conversation window (for example a local Reply).
    key = visitId ? JSON.stringify([request.conversation, request.parentId ?? null]) : JSON.stringify(request),
    current = useRef(key),
    currentVisit = useRef(visitId),
    loadedVisit = useRef(visitId),
    viewportOffset = useRef<number | undefined>(undefined),
    epoch = useRef(0),
    sequence = useRef(0),
    lastRevision = useRef(revision),
    pendingRevision = useRef<{ key: string; visitId: string | undefined; epoch: number } | null>(null),
    restore = useRef(false);
  current.current = key;
  currentVisit.current = visitId;
  const [state, setState] = useState<HistoryWindow>({
      key: '',
      history: null,
      firstIndex: 1_000_000,
      focusId: null,
      loading: true,
      busy: false,
      error: '',
      arrivals: false,
    }),
    latest = useRef(state);
  latest.current = state;
  const keep = (next: HistoryWindow): void => {
    if (next.history) {
      windows.delete(next.key);
      windows.set(next.key, { history: next.history, firstIndex: next.firstIndex, focusId: next.focusId, visitId });
      while (windows.size > 3) windows.delete(windows.keys().next().value!);
      if (visitId && loadedVisit.current === visitId && currentVisit.current === visitId)
        visits.set<VisitHistory>(visitId, `chat-history:${next.key}`, {
          ids: next.history.messages.map((message) => message.id),
          olderCursor: next.history.olderCursor,
          newerCursor: next.history.newerCursor,
          firstIndex: next.firstIndex,
          focusId: next.focusId,
          ...(viewportOffset.current !== undefined ? { viewportOffset: viewportOffset.current } : {}),
        });
    }
  };
  const put = useCallback(
    (change: (previous: HistoryWindow) => HistoryWindow) =>
      setState((previous) => {
        const next = change(previous);
        keep(next);
        return next;
      }),
    [visitId, visits],
  );
  const fresh = useCallback(async (): Promise<void> => {
    const e = epoch.current,
      ticket = ++sequence.current;
    put((prev) => ({ ...prev, busy: true, error: '' }));
    try {
      const history = await brief().chatHistory({ ...request, limit: request.limit ?? CHAT_WINDOW_SIZE });
      if (
        current.current === key &&
        currentVisit.current === visitId &&
        epoch.current === e &&
        sequence.current === ticket
      ) {
        viewportOffset.current = undefined;
        put(() => ({
          key,
          history,
          firstIndex: 1_000_000,
          focusId: request.aroundId ?? history.messages.at(-1)?.id ?? null,
          loading: false,
          busy: false,
          error: '',
          arrivals: false,
        }));
      }
    } catch {
      if (
        current.current === key &&
        currentVisit.current === visitId &&
        epoch.current === e &&
        sequence.current === ticket
      ) {
        windows.delete(key);
        put((prev) => ({
          ...prev,
          history: null,
          loading: false,
          busy: false,
          error: 'Conversation unavailable. Retry or review this source in Settings.',
        }));
      }
    }
  }, [key, put, visitId]);
  const rehydrate = useCallback(
    async (saved: VisitHistory): Promise<void> => {
      const e = epoch.current,
        ticket = ++sequence.current;
      try {
        const records: ChatMessage[] = [];
        for (let i = 0; i < saved.ids.length; i += 50) {
          const rows = await brief().chatSelectedMessages(request.conversation, saved.ids.slice(i, i + 50));
          if (
            current.current !== key ||
            currentVisit.current !== visitId ||
            epoch.current !== e ||
            sequence.current !== ticket
          )
            return;
          records.push(...rows);
        }
        const newest = await brief().chatHistory({
          conversation: request.conversation,
          ...(request.parentId ? { parentId: request.parentId } : {}),
          limit: CHAT_WINDOW_SIZE,
        });
        if (
          current.current !== key ||
          currentVisit.current !== visitId ||
          epoch.current !== e ||
          sequence.current !== ticket
        )
          return;
        const held = new Set(records.map((row) => row.id));
        const contiguous =
          saved.newerCursor === null && (records.length === 0 || newest.messages.some((row) => held.has(row.id)));
        put(() => ({
          key,
          history: {
            ...newest,
            messages: contiguous ? mergeChatMessages(records, newest.messages) : mergeChatMessages([], records),
            olderCursor: saved.olderCursor,
            newerCursor: contiguous ? newest.newerCursor : saved.newerCursor,
          },
          firstIndex: saved.firstIndex,
          focusId: saved.focusId,
          loading: false,
          busy: false,
          error: '',
          arrivals: false,
        }));
      } catch {
        if (
          current.current === key &&
          currentVisit.current === visitId &&
          epoch.current === e &&
          sequence.current === ticket
        ) {
          if (visitId) visits.update<VisitHistory>(visitId, `chat-history:${key}`, () => undefined);
          windows.delete(key);
          put((previous) => ({
            ...previous,
            history: null,
            loading: false,
            busy: false,
            error: 'Conversation unavailable. Stored messages may have been removed. Retry in Settings.',
          }));
        }
      }
    },
    [key, put, visitId],
  );
  const update = useCallback(async (): Promise<void> => {
    const previous = latest.current;
    if (previous.key !== key || !previous.history || previous.busy) return;
    const e = epoch.current,
      ticket = ++sequence.current,
      old = previous.history;
    try {
      const records: ChatMessage[] = [];
      // Each consistent reader response remains bounded to 50, including explicit loaded history.
      for (let i = 0; i < old.messages.length; i += 50) {
        const rows = await brief('background').chatSelectedMessages(
          request.conversation,
          old.messages.slice(i, i + 50).map((m) => m.id),
        );
        if (
          current.current !== key ||
          currentVisit.current !== visitId ||
          epoch.current !== e ||
          sequence.current !== ticket
        )
          return;
        records.push(...rows);
      }
      const newest = await brief('background').chatHistory({
        conversation: request.conversation,
        ...(request.parentId ? { parentId: request.parentId } : {}),
        limit: CHAT_WINDOW_SIZE,
      });
      if (
        current.current !== key ||
        currentVisit.current !== visitId ||
        epoch.current !== e ||
        sequence.current !== ticket
      )
        return;
      const held = new Set(records.map((m) => m.id)),
        incoming = newest.messages.filter((m) => !held.has(m.id));
      const contiguous =
        old.newerCursor === null && (old.messages.length === 0 || newest.messages.some((m) => held.has(m.id)));
      put((prev) => ({
        ...prev,
        loading: false,
        history: {
          ...old,
          conversation: newest.conversation,
          total: newest.total,
          messages: contiguous ? mergeChatMessages(records, newest.messages) : mergeChatMessages([], records),
          newerCursor: contiguous ? newest.newerCursor : old.newerCursor,
          parentImported: newest.parentImported,
          incompleteContext: newest.incompleteContext,
        },
        arrivals:
          prev.arrivals ||
          (!contiguous &&
            incoming.length > 0 &&
            (newest.total > old.total || (newest.conversation.newest ?? 0) > (old.conversation.newest ?? 0))),
        error: '',
      }));
    } catch (error) {
      if (
        current.current === key &&
        currentVisit.current === visitId &&
        epoch.current === e &&
        sequence.current === ticket
      ) {
        const removed = /account-(?:removing|removed)/.test(String(error));
        if (removed) windows.delete(key);
        put((prev) => ({
          ...prev,
          history: removed ? null : prev.history,
          loading: false,
          error: 'Conversation unavailable. Stored messages may have been removed. Retry in Settings.',
        }));
      }
    }
  }, [key, put, visitId]);
  useEffect(() => {
    const e = ++epoch.current;
    lastRevision.current = revision;
    pendingRevision.current = null;
    loadedVisit.current = visitId;
    const cached = windows.get(key);
    const saved = visitId ? visits.get<VisitHistory>(visitId, `chat-history:${key}`) : undefined;
    if (cached && cached.visitId === visitId) {
      restore.current = true;
      viewportOffset.current = saved?.viewportOffset;
      setState({ ...cached, key, loading: true, busy: false, error: '', arrivals: false });
    } else if (saved) {
      restore.current = false;
      viewportOffset.current = saved.viewportOffset;
      setState({
        key,
        history: null,
        firstIndex: saved.firstIndex,
        focusId: saved.focusId,
        loading: true,
        busy: false,
        error: '',
        arrivals: false,
      });
      void rehydrate(saved);
    } else {
      restore.current = false;
      viewportOffset.current = undefined;
      setState({
        key,
        history: null,
        firstIndex: 1_000_000,
        focusId: request.aroundId ?? null,
        loading: true,
        busy: false,
        error: '',
        arrivals: false,
      });
      void fresh();
    }
    return () => {
      if (epoch.current === e) {
        ++epoch.current;
        ++sequence.current;
      }
    };
  }, [key, visitId, fresh, rehydrate]);
  useEffect(() => {
    if (lastRevision.current !== revision) {
      lastRevision.current = revision;
      const previous = latest.current;
      if (previous.key !== key || !previous.history || previous.loading || previous.busy)
        pendingRevision.current = { key, visitId, epoch: epoch.current };
      else void update();
    }
  }, [revision, update]);
  useEffect(() => {
    const pending = pendingRevision.current;
    if (
      !pending ||
      pending.key !== key ||
      pending.visitId !== visitId ||
      pending.epoch !== epoch.current ||
      state.key !== key ||
      !state.history ||
      state.loading ||
      state.busy
    )
      return;
    pendingRevision.current = null;
    void update();
  }, [key, visitId, state.key, state.history, state.loading, state.busy, update]);
  // A restored window must revalidate every record, including hard removals while away.
  useEffect(() => {
    if (state.key === key && state.history && restore.current) {
      restore.current = false;
      void update();
    }
  }, [state.key, key, update]);
  const load = async (direction: 'older' | 'newer'): Promise<void> => {
    const previous = latest.current,
      history = previous.key === key ? previous.history : null,
      cursor = direction === 'older' ? history?.olderCursor : history?.newerCursor;
    if (!history || !cursor || previous.busy) return;
    const e = epoch.current,
      ticket = ++sequence.current;
    put((prev) => ({ ...prev, busy: true, error: '' }));
    try {
      const page = await brief().chatHistory({
        conversation: request.conversation,
        ...(request.parentId ? { parentId: request.parentId } : {}),
        cursor,
        direction,
        limit: CHAT_WINDOW_SIZE,
      });
      if (
        current.current !== key ||
        currentVisit.current !== visitId ||
        epoch.current !== e ||
        sequence.current !== ticket
      )
        return;
      const added = page.messages.filter((m) => !history.messages.some((old) => old.id === m.id)).length;
      put((prev) => ({
        ...prev,
        busy: false,
        firstIndex: prev.firstIndex - (direction === 'older' ? added : 0),
        history: {
          ...history,
          conversation: page.conversation,
          total: page.total,
          messages: mergeChatMessages(history.messages, page.messages),
          ...(direction === 'older' ? { olderCursor: page.olderCursor } : { newerCursor: page.newerCursor }),
        },
      }));
    } catch {
      if (
        current.current === key &&
        currentVisit.current === visitId &&
        epoch.current === e &&
        sequence.current === ticket
      )
        put((prev) => ({ ...prev, busy: false, error: 'Could not load this history window. Retry.' }));
    }
  };
  const visible =
    state.key === key
      ? { ...state, history: state.loading ? null : state.history }
      : {
          key,
          history: null,
          firstIndex: 1_000_000,
          focusId: null,
          loading: true,
          busy: false,
          error: '',
          arrivals: false,
        };
  return {
    ...visible,
    load,
    refresh: fresh,
    focus: (id, offset = 0) => {
      viewportOffset.current = offset;
      put((prev) => ({ ...prev, focusId: id }));
    },
    ...(viewportOffset.current !== undefined ? { viewportOffset: viewportOffset.current } : {}),
  };
}
