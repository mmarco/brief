/**
 * The Teams facts that the shared Chat page needs beside the shared reads (unify-teams-shared-surfaces D5): the
 * Microsoft key that the Teams action owner takes, the conversation facts that its fences check, and the held action
 * grants of the shown messages. The shared reads name the Teams source account; only this context names the key.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { TeamsConversation, TeamsPermissions, TeamsView } from '../../../../shared/web/teamsView';
import { brief } from '../../lib/brief';

/** One message's held grants: what the Teams action owner allows for this exact revision. */
export interface TeamsGrant {
  edit: boolean;
  delete: boolean;
  reactions: { choices: string[]; current: string | null } | null;
  previewFiles: string[];
  /** An edit, delete or reaction of this message is in flight or uncertain in main. No change is offered. */
  pending: boolean;
}
const NO_GRANT: TeamsGrant = { edit: false, delete: false, reactions: null, previewFiles: [], pending: false };

export interface TeamsChatValue {
  accountKey: string;
  /** The conversation as the Teams reads hold it (kind, team, privacy). Null until it loads or when it is gone. */
  conversation: TeamsConversation | null;
  view: TeamsView | null;
  refresh(): void;
  grant(root: string | null, id: string, revision: number): TeamsGrant | undefined;
  subscribe(listener: () => void): () => void;
  version(): number;
}
const TeamsChatContext = createContext<TeamsChatValue | null>(null);
export const useTeamsChat = (): TeamsChatValue | null => useContext(TeamsChatContext);

/**
 * Where the Teams facts of a conversation are: loading, ready, failed (a read failed: Retry reads again) or unavailable
 * (the account or conversation is no longer in Brief). Null outside a Teams scope.
 */
export interface TeamsChatStatus {
  state: 'loading' | 'ready' | 'failed' | 'unavailable';
  retry(): void;
}
const TeamsChatStatusContext = createContext<TeamsChatStatus | null>(null);
export const useTeamsChatStatus = (): TeamsChatStatus | null => useContext(TeamsChatStatusContext);
/** How the scope's Microsoft key resolves, for the provider's status while it has no key. */
type TeamsLinkStatus = { state: 'loading' | 'failed' | 'unavailable'; retry(): void };

function grantOf(permissions: TeamsPermissions, id: string, revision: number): TeamsGrant {
  const owned = permissions.owned.find((g) => g.id === id && g.revision === revision);
  const reaction = permissions.reactions?.find((r) => r.id === id && r.revision === revision);
  return {
    edit: !!owned?.edit,
    delete: !!owned?.delete,
    reactions: reaction ? { choices: reaction.choices, current: reaction.current } : null,
    previewFiles: (permissions.previewFiles ?? []).filter((f) => f.message === id).map((f) => f.fileId),
    pending: !!permissions.pending?.includes(id),
  };
}

/**
 * Reads the conversation facts once per refresh, and the grants of the messages that ask for them, in batches of at
 * most 50 per thread root. Both are held reads: opening a conversation writes nothing to Teams and marks nothing read.
 * Without a Microsoft key (not Teams, or not resolved yet) it reads nothing and provides no Teams facts, so a caller
 * can keep one tree while the key resolves.
 */
export function TeamsChatProvider({
  accountKey,
  conversation,
  revision,
  link,
  children,
}: {
  accountKey: string | null;
  conversation: string;
  revision: number;
  /** A Teams scope whose key is not resolved yet: how it resolves. */
  link?: TeamsLinkStatus | undefined;
  children?: React.ReactNode;
}): JSX.Element {
  const [view, setView] = useState<TeamsView | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [epoch, setEpoch] = useState(0);
  // Each grant keeps the read generation it came from. A revision starts a new generation: the held grants stay shown
  // until the new read replaces them, and a reply asked in an older generation is ignored.
  const grants = useRef(new Map<string, { grant: TeamsGrant; generation: number }>());
  const generation = useRef(0);
  const asked = useRef(new Map<string, number>());
  const scope = useRef<string | null>(null);
  const pending = useRef(new Map<string, Map<string, { id: string; revision: number }>>());
  const listeners = useRef(new Set<() => void>());
  const counter = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const emit = useCallback(() => {
    counter.current++;
    for (const listener of listeners.current) listener();
  }, []);
  useEffect(() => {
    if (accountKey === null) return;
    let current = true;
    void brief()
      .readTeamsView({ account: accountKey, conversation, direct: true })
      .then(
        (next) => {
          if (!current) return;
          setView(next);
          setReadFailed(false);
        },
        () => {
          // A failed refresh keeps the facts already read; without any, the status offers Retry.
          if (current) setReadFailed(true);
        },
      );
    generation.current++;
    // Another account or conversation holds none of these grants.
    const key = JSON.stringify([accountKey, conversation]);
    if (scope.current !== key) grants.current.clear();
    scope.current = key;
    emit();
    return () => {
      current = false;
    };
  }, [accountKey, conversation, revision, epoch, emit]);
  const flush = useCallback(() => {
    timer.current = null;
    const batches = [...pending.current];
    pending.current.clear();
    for (const [root, messages] of batches) {
      const list = [...messages.values()];
      for (let i = 0; accountKey !== null && i < list.length; i += 50) {
        const page = list.slice(i, i + 50);
        const at = generation.current;
        const settle = (grantFor: (m: { id: string; revision: number }) => TeamsGrant) => {
          // A reply asked before the latest revision is stale: a newer read replaces it, or has already.
          if (at !== generation.current) return;
          for (const m of page) {
            const key = `${root}|${m.id}|${m.revision}`;
            grants.current.set(key, { grant: grantFor(m), generation: at });
            asked.current.delete(key);
          }
          emit();
        };
        void brief()
          .teamsMessagePermissions(accountKey, conversation, root || null, page)
          .then(
            (permissions) => settle((m) => grantOf(permissions, m.id, m.revision)),
            () => settle(() => NO_GRANT),
          );
      }
    }
  }, [accountKey, conversation, emit]);
  const value = useMemo<TeamsChatValue | null>(
    () =>
      accountKey === null
        ? null
        : {
            accountKey,
            conversation: view?.conversations.find((c) => c.id === conversation) ?? null,
            view,
            refresh: () => setEpoch((n) => n + 1),
            grant: (root, id, revision) => {
              const key = `${root ?? ''}|${id}|${revision}`;
              const held = grants.current.get(key);
              if (held?.generation === generation.current) return held.grant;
              // Ask once per generation. Until the answer arrives, an older grant stays shown.
              if (asked.current.get(key) !== generation.current) {
                asked.current.set(key, generation.current);
                const batch = pending.current.get(root ?? '') ?? new Map<string, { id: string; revision: number }>();
                batch.set(key, { id, revision });
                pending.current.set(root ?? '', batch);
                if (timer.current === null) timer.current = setTimeout(flush, 0);
              }
              return held?.grant;
            },
            subscribe: (listener) => {
              listeners.current.add(listener);
              return () => listeners.current.delete(listener);
            },
            version: () => counter.current,
          },
    [accountKey, conversation, view, flush],
  );
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  const linkState = link?.state,
    linkRetry = link?.retry;
  const status = useMemo<TeamsChatStatus | null>(() => {
    if (accountKey === null) return linkState && linkRetry ? { state: linkState, retry: linkRetry } : null;
    return {
      state: view ? 'ready' : readFailed ? 'failed' : 'loading',
      retry: () => setEpoch((n) => n + 1),
    };
  }, [accountKey, linkState, linkRetry, view, readFailed]);
  return (
    <TeamsChatStatusContext.Provider value={status}>
      <TeamsChatContext.Provider value={value}>{children}</TeamsChatContext.Provider>
    </TeamsChatStatusContext.Provider>
  );
}

/** The held grants of one message; undefined while they load. Subscribes to the provider's grant store. */
export function useTeamsGrant(
  chat: TeamsChatValue | null,
  root: string | null,
  id: string,
  revision: number | null,
): TeamsGrant | undefined {
  useSyncExternalStore(chat?.subscribe ?? noSubscribe, chat?.version ?? zero);
  return chat && revision !== null ? chat.grant(root, id, revision) : undefined;
}
const noSubscribe = () => () => undefined;
const zero = () => 0;

/**
 * The Teams facts around a shared reader or composer that knows the conversation only by its Teams source account
 * (the Inbox reader, a Drafts row). It resolves the Microsoft key once through chatTeamsLink, the one converter, and
 * then provides TeamsChatProvider. Any other source passes through. The provider is always in the tree, with no key
 * until it resolves, so the children keep their identity: the reader and the reply box mount once.
 */
export function TeamsConversationScope({
  conversation,
  revision,
  children,
}: {
  conversation: { source: string; accountId: string; nativeConversationId: string };
  revision: number;
  children?: React.ReactNode;
}): JSX.Element {
  const teams = conversation.source === 'teams';
  const [accountKey, setAccountKey] = useState<string | null>(null);
  const [linkState, setLinkState] = useState<TeamsLinkStatus['state']>('loading');
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  useEffect(() => {
    if (!teams) return;
    let current = true;
    setLinkState('loading');
    void brief()
      .chatTeamsLink({
        accountId: conversation.accountId,
        nativeConversationId: conversation.nativeConversationId,
        message: null,
      })
      .then(
        (answer) => {
          if (!current) return;
          setAccountKey(answer?.accountKey ?? null);
          if (!answer) setLinkState('unavailable');
        },
        () => {
          if (current) setLinkState('failed');
        },
      );
    return () => {
      current = false;
    };
  }, [teams, conversation.accountId, conversation.nativeConversationId, attempt]);
  const link = useMemo(() => ({ state: linkState, retry }), [linkState, retry]);
  return (
    <TeamsChatProvider
      accountKey={teams ? accountKey : null}
      conversation={conversation.nativeConversationId}
      revision={revision}
      link={teams ? link : undefined}
    >
      {children}
    </TeamsChatProvider>
  );
}
