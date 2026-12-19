import { brief } from './brief.js';
import { ChatMuteClock } from './chatMuteClock';
import { ChatNavigationCache, readNavigationPage } from './chatNavigationCache';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import {
  CHAT_SOURCES,
  isChatSource,
  type ChatLocalChange,
  type ChatNavigationChoice,
  type ChatNavigationState,
  type ChatReadJob,
} from '../../../shared/web/chat';
import type { InspectionSummary } from '../../../shared/web/sourceInspection';
import type { ConnectorState } from '../../../shared/web/types';
export function chatRouteMode(path: string): 'chat' | 'brief' | null {
  return path === '/ask' || path.startsWith('/ask/')
    ? 'brief'
    : path === '/chat' || path.startsWith('/chat/')
      ? 'chat'
      : null;
}
interface ChatState {
  cache: ChatNavigationCache;
  navigation: ChatNavigationState;
  mode: 'chat' | 'brief';
  revision: number;
  summaries: InspectionSummary[];
  error: string;
  ready: boolean;
  statuses: ConnectorState[];
  jobs: ChatReadJob[];
  fileProgress: Record<string, NonNullable<ChatLocalChange['fileProgress']>>;
  /**
   * The last change to which files a draft holds (a file added, removed or failed), with its accounts. A copy's
   * progress is in `fileProgress` instead. A `files` change does not bump `revision`, so an open composer reads its
   * draft again on this.
   */
  draftFiles: { sequence: number; accountIds: string[] };
  /**
   * Save a Chat choice: the sources and the accounts the user hid (fix-chat-hidden-accounts). Main owns the rule and
   * answers the read scope; a caller may spread `navigation`, since only the choice's own fields are sent.
   */
  choose: (choice: ChatNavigationChoice) => Promise<void>;
  /**
   * The Brief | Chat switch: the lower rail only, never a navigation. The mode the run last shows is saved for the next
   * launch (complete-uat-ws10-navigation-recovery D4, REV-23).
   */
  selectMode: (mode: 'chat' | 'brief') => void;
  refresh: () => void;
}
const Context = createContext<ChatState | null>(null);
/** One local event owner for the shell and every Chat view, including compact navigation. */
export function ChatStateProvider({ children }: { children: ReactNode }): JSX.Element {
  const { pathname } = useLocation(),
    [navigation, setNavigation] = useState<ChatNavigationState>({
      mode: 'brief',
      sources: [...CHAT_SOURCES],
      accountIds: [],
      hiddenAccountIds: [],
    });
  const [revision, setRevision] = useState(0),
    [summaries, setSummaries] = useState<InspectionSummary[]>([]),
    [jobs, setJobs] = useState<ChatReadJob[]>([]);
  const [statuses, setStatuses] = useState<ConnectorState[]>([]);
  const [draftFiles, setDraftFiles] = useState<ChatState['draftFiles']>({ sequence: 0, accountIds: [] });
  const [fileProgress, setFileProgress] = useState<ChatState['fileProgress']>({}),
    [error, setError] = useState(''),
    [ready, setReady] = useState(false);
  const cache = useMemo(() => new ChatNavigationCache(readNavigationPage), []);
  // Saved scope and mode cross launches (REV-23). An Ask or Chat address selects its rail when it is entered; any other
  // page keeps the run's choice, and the switch changes it on any page. The first navigation read adopts the saved
  // mode unless an address or the user already chose one; after that the session's mode wins and is saved.
  const [session, setSession] = useState(() => ({ path: pathname, mode: chatRouteMode(pathname) ?? 'brief' }));
  let mode: 'chat' | 'brief' = session.mode;
  if (session.path !== pathname) {
    mode = chatRouteMode(pathname) ?? session.mode;
    setSession({ path: pathname, mode });
  }
  const sessionMode = useRef(mode);
  sessionMode.current = mode;
  const routePath = useRef(pathname);
  routePath.current = pathname;
  const inChat = pathname === '/chat' || pathname.startsWith('/chat/');
  // The user switched or chose a scope before the saved mode arrived; that choice wins over it.
  const userSelected = useRef(false);
  const selectMode = useCallback((next: 'chat' | 'brief') => {
    userSelected.current = true;
    sessionMode.current = next;
    setSession((previous) => (previous.mode === next ? previous : { ...previous, mode: next }));
  }, []);
  const settledNavigation = useRef(navigation);
  const summaryGeneration = useRef(0);
  const navigationLoaded = useRef(false),
    summariesLoaded = useRef(false),
    statusesLoaded = useRef(false);
  const sequence = useRef(0),
    sourceSequence = useRef(new Map<string, number>()),
    navGeneration = useRef(0),
    mounted = useRef(true),
    refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refresh = useCallback(() => {
    if (refreshTimer.current === null)
      refreshTimer.current = setTimeout(() => {
        refreshTimer.current = null;
        if (mounted.current) setRevision((r) => r + 1);
      }, 80);
  }, []);
  const readNavigation = useCallback(async (lane: 'foreground' | 'background' = 'foreground') => {
    const generation = ++navGeneration.current;
    try {
      const next = await (lane === 'background' ? brief('background') : brief()).chatNavigation();
      if (mounted.current && generation === navGeneration.current) {
        settledNavigation.current = next;
        if (!navigationLoaded.current) {
          if (!userSelected.current && chatRouteMode(routePath.current) === null) {
            sessionMode.current = next.mode;
            setSession((previous) => (previous.mode === next.mode ? previous : { ...previous, mode: next.mode }));
          }
        }
        navigationLoaded.current = true;
        const adopted = { ...next, mode: sessionMode.current };
        // Keep the object when nothing changed: the rail cache and every consumer key on it.
        setNavigation((previous) => (JSON.stringify(previous) === JSON.stringify(adopted) ? previous : adopted));
        setError('');
        setReady(true);
      }
    } catch {
      if (mounted.current && generation === navGeneration.current) {
        setError('Chat preferences unavailable.');
        setReady(true);
      }
    }
  }, []);
  const choose = useCallback(
    async (choice: ChatNavigationChoice): Promise<void> => {
      const next = {
        mode: choice.mode,
        sources: choice.sources,
        hiddenAccountIds: choice.hiddenAccountIds,
      };
      const generation = ++navGeneration.current;
      selectMode(next.mode);
      // Shown at once; the read scope (`accountIds`) stays as it was until main answers with the derived one.
      setNavigation((previous) => ({ ...previous, ...next }));
      setReady(true);
      try {
        const saved = await brief().setChatNavigation(next);
        if (mounted.current && generation === navGeneration.current) {
          settledNavigation.current = saved;
          setNavigation(saved);
          setError('');
        }
      } catch {
        let restored = settledNavigation.current;
        try {
          restored = await brief().chatNavigation();
        } catch {
          /* Keep the last confirmed scope if preferences are unavailable. */
        }
        if (mounted.current && generation === navGeneration.current) {
          settledNavigation.current = restored;
          setNavigation({ ...restored, mode: sessionMode.current });
          setError('Could not save Chat preferences.');
        }
      }
    },
    [selectMode],
  );
  useEffect(() => {
    mounted.current = true;
    cache.resume();
    void readNavigation();
    const local = brief().onChatLocalChanged((change) => {
      if (change.sequence <= sequence.current) return;
      sequence.current = change.sequence;
      if (change.kind === 'navigation') void readNavigation(navigationLoaded.current ? 'background' : 'foreground');
      if (change.readJob) {
        const job = change.readJob;
        setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)].slice(0, 20));
      }
      if (change.kind === 'files' && !change.fileProgress)
        setDraftFiles({ sequence: change.sequence, accountIds: change.accountIds });
      if (change.fileProgress) {
        const progress = change.fileProgress;
        setFileProgress((prev) => {
          const entries = Object.entries(prev)
            .filter(([id]) => id !== progress.fileId)
            .slice(-199);
          return { ...Object.fromEntries(entries), [progress.fileId]: progress };
        });
      }
      // The rail holds conversation sections only: drafts and followed threads are Inbox filters now.
      // A favorite the user just changed shows in the rail at once, ahead of background reads.
      if (change.kind === 'favorites') cache.favoritesChanged(change.accountIds);
      if (change.kind === 'read' && !change.readJob?.state.match(/preparing|running/))
        cache.invalidate(change.accountIds, ['recent']);
      if (change.kind !== 'navigation' && change.kind !== 'files') refresh();
    });
    // A Brief star on a chat in Inbox is that chat's Favorite, but main announces it only as an Inbox change.
    const inbox = brief().onInboxLocalChanged?.((change) => {
      if (change.kind !== 'stars') return;
      cache.favoritesChanged(change.accountIds);
      refresh();
    });
    const source = brief().onSourceDataChanged((change) => {
      const last = sourceSequence.current.get(change.accountId) ?? 0;
      if (change.sequence > last) {
        sourceSequence.current.set(change.accountId, change.sequence);
        if (change.accountId !== 'contacts') cache.invalidateSource(change.accountId);
        refresh();
      }
    });
    const catalogSequence = { current: 0 };
    const catalog = brief().onChatCatalogChanged((change) => {
      if (change.sequence <= catalogSequence.current) return;
      catalogSequence.current = change.sequence;
      cache.invalidate(change.accountIds, ['recent', 'favorites']);
      refresh();
    });
    const connector = brief().onConnectorStatusChanged(() => {
      // The read scope names the shown accounts while one is hidden, and an account that is being removed changes
      // the answer, so every account change reads it again. An unchanged answer keeps the state it had.
      if (navigationLoaded.current) void readNavigation('background');
      if (!routePath.current.startsWith('/chat') && !cache.hasEntries()) return;
      const generation = ++summaryGeneration.current;
      void (summariesLoaded.current ? brief('background') : brief())
        .inspectionSummaries()
        .then((rows) => {
          if (!mounted.current || generation !== summaryGeneration.current) return;
          cache.bindAccounts(rows);
          summariesLoaded.current = true;
          setSummaries(rows.filter((s) => isChatSource(s.source)));
        })
        .catch(() => {});
      refresh();
    });
    return () => {
      mounted.current = false;
      if (refreshTimer.current !== null) {
        clearTimeout(refreshTimer.current);
        refreshTimer.current = null;
      }
      local();
      inbox?.();
      source();
      connector();
      catalog();
      cache.dispose();
    };
  }, [readNavigation, refresh, cache]);
  useEffect(() => {
    if (!ready || (!inChat && !cache.hasEntries())) return;
    let current = true;
    const generation = ++summaryGeneration.current;
    void (summariesLoaded.current ? brief('background') : brief())
      .inspectionSummaries()
      .then((rows) => {
        if (current && generation === summaryGeneration.current) {
          cache.bindAccounts(rows);
          summariesLoaded.current = true;
          setSummaries(rows.filter((s) => isChatSource(s.source)));
        }
      })
      .catch(() => {
        if (current) setError('Chat source status unavailable.');
      });
    return () => {
      current = false;
    };
  }, [ready, inChat, revision, cache]);
  useEffect(() => {
    if (!ready || !inChat) return;
    let current = true;
    void brief()
      .chatReadJobs()
      .then((rows) => {
        if (current) setJobs(rows);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [ready, inChat]);
  useEffect(() => {
    if (!ready || !inChat) return;
    let current = true;
    void (statusesLoaded.current ? brief('background') : brief())
      .listConnectorStatus()
      .then((rows) => {
        if (current) {
          statusesLoaded.current = true;
          setStatuses(rows.filter((s) => isChatSource(s.id)));
        }
      })
      .catch(() => {
        if (current) {
          setStatuses([]);
          setError('Chat source status unavailable.');
        }
      });
    return () => {
      current = false;
    };
  }, [ready, inChat, revision]);
  useEffect(() => {
    const clock = new ChatMuteClock(
      (now) => cache.nextMuteExpiry(now),
      () => cache.clockChanged(),
    );
    const unsubscribe = cache.subscribe(clock.schedule);
    clock.schedule();
    const resume = (): void => {
      if (!document.hidden) clock.resume();
    };
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      unsubscribe();
      clock.stop();
      window.removeEventListener('focus', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [cache]);
  useEffect(() => {
    if (ready) cache.activate(navigation);
  }, [ready, navigation, cache]);
  // Consumers spread `navigation` into `choose`, so it reports the session mode, not the one last saved.
  const shownNavigation = useMemo(
    () => (navigation.mode === mode ? navigation : { ...navigation, mode }),
    [navigation, mode],
  );
  const value = useMemo(
    () => ({
      cache,
      navigation: shownNavigation,
      mode,
      revision,
      summaries,
      statuses,
      jobs,
      fileProgress,
      draftFiles,
      error,
      ready,
      choose,
      selectMode,
      refresh,
    }),
    [
      cache,
      shownNavigation,
      mode,
      revision,
      summaries,
      statuses,
      jobs,
      fileProgress,
      draftFiles,
      error,
      ready,
      choose,
      selectMode,
      refresh,
    ],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useChatState(): ChatState {
  const state = useContext(Context);
  if (!state) throw new Error('ChatStateProvider missing');
  return state;
}

export function useOptionalChatState(): ChatState | null {
  return useContext(Context);
}
