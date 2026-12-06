import { createNavigationVisitState } from './navigationVisitState';
import { brief } from './brief.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import type { ChatDeltaEvent, ChatStateEvent, ChatToolEvent, ChatView } from '../../../shared/web/types.js';
import { applyDelta, upsertToolCall } from './askSessionRules.js';
import { purgeChatView, useSourceEvidencePurged } from './sourceEvidencePurge.js';
import { ASK_VISIT_SLOT, acceptAskSend, editAskDraft, emptyAskSnapshot } from './askNavigationState.js';
import type { AskNavigationSnapshot } from './askNavigationState.js';
import {
  useNavigationNavigate,
  useNavigationVisitStore,
  useOptionalNavigationHistory,
} from './navigationHistoryContext.js';
import { moveDraftContact, questionWithMention, type DraftContact } from './contactMention.js';
import { askErrorText } from './askRefusals.js';

/** The error's message, or the missing-key refusal's copy (REV-24). */
const errorText = askErrorText;

type SessionEvent =
  | { kind: 'delta'; value: ChatDeltaEvent }
  | { kind: 'tool'; value: ChatToolEvent }
  | { kind: 'state'; value: ChatStateEvent };

function applyEvent(view: ChatView, event: SessionEvent): { view: ChatView; refresh: boolean } {
  if (event.kind === 'delta') {
    const at = view.messages.findIndex((message) => message.id === event.value.messageId);
    if (at === -1) return { view, refresh: false }; // another branch
    const { text, gap } = applyDelta(view.messages[at]!.content, event.value);
    if (gap) return { view, refresh: true };
    const messages = [...view.messages];
    messages[at] = { ...messages[at]!, content: text };
    return { view: { ...view, messages }, refresh: false };
  }
  if (event.kind === 'tool') {
    if (!view.messages.some((message) => message.id === event.value.messageId)) return { view, refresh: false };
    return {
      view: { ...view, toolCalls: upsertToolCall(view.toolCalls, event.value.toolCall) },
      refresh: event.value.toolCall.status !== 'running',
    };
  }
  const at = view.messages.findIndex((message) => message.id === event.value.message.id);
  if (at === -1) return { view, refresh: false };
  // An answer never goes back to streaming: a buffered streaming snapshot replayed onto a read that already holds the
  // finished answer is older than it (BUG-013).
  if (event.value.message.status === 'streaming' && view.messages[at]!.status !== 'streaming')
    return { view, refresh: false };
  const messages = [...view.messages];
  messages[at] = event.value.message;
  return { view: { ...view, messages }, refresh: false };
}

/** Events kept for answers the loaded view does not hold yet; the oldest go first past this bound. */
const MAX_BUFFERED_EVENTS = 500;

function holdsMessage(view: ChatView, event: Exclude<SessionEvent, { kind: 'tool' }>): boolean {
  const id = event.kind === 'delta' ? event.value.messageId : event.value.message.id;
  return view.messages.some((message) => message.id === id);
}

/**
 * Where a session lives (D145). Without options it is Ask's page: the route's chat, the `'ask'` visit slot, and a first
 * send that renames the visit to `/ask/:chatId`. A host that owns its chat (the Contact pane) passes `chatId`, its own
 * `slot` for the visit's draft, and `onCreated`: its first send carries `contactId` and hands the new chat to the host
 * instead of renaming the visit or navigating.
 */
export interface AskSessionOptions {
  /** Keep the window dock independent of host visits. */
  windowScoped?: boolean;
  suspended?: boolean;
  contextRecordIds?: string[];
  chatId?: string | undefined;
  slot?: string;
  contactId?: string | undefined;
  onCreated?: ((chatId: string) => void) | undefined;
}

/** The one renderer owner for a mounted Ask conversation and its event set. */
export function useAskSession(options?: AskSessionOptions) {
  const { chatId: paramChatId } = useParams<{ chatId: string }>();
  const onCreated = options?.onCreated;
  const embedded = onCreated !== undefined;
  // The host's chat, or the route's on Ask's page. Named for the route because Ask's page is the default host.
  const routeChatId = embedded ? options?.chatId : (options?.chatId ?? paramChatId);
  const slot = options?.slot ?? ASK_VISIT_SLOT;
  const contactId = options?.contactId;
  const onCreatedRef = useRef(onCreated);
  onCreatedRef.current = onCreated;
  const contactIdRef = useRef(contactId);
  contactIdRef.current = contactId;
  const navigate = useNavigationNavigate('update');
  const navigation = useOptionalNavigationHistory();
  const hostStore = useNavigationVisitStore();
  const [dockStore] = useState(() => {
    const store = createNavigationVisitState();
    store.retain(new Set(['assistant-dock']));
    return store;
  });
  const visitStore = options?.windowScoped ? dockStore : hostStore;
  const suspended = options?.suspended ?? false;
  const visitId = options?.windowScoped ? 'assistant-dock' : (navigation?.visitId ?? null);
  const attachedRecords = useRef(options?.contextRecordIds);
  attachedRecords.current = options?.contextRecordIds;
  const activeVisitRef = useRef(visitId);
  activeVisitRef.current = visitId;
  const location = useLocation();
  const [chat, setChat] = useState<ChatView | null>(null);
  const chatRef = useRef<ChatView | null>(null);
  const bufferedEvents = useRef<SessionEvent[]>([]);
  const refreshPending = useRef(false);
  const reloadTimer = useRef<number | null>(null);
  const [question, setQuestion] = useState('');
  const [draftContact, setDraftContact] = useState<DraftContact>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [regenerating, setRegenerating] = useState(false);
  const sendingRef = useRef(false);
  const regeneratingRef = useRef(false);
  const loadGeneration = useRef(0);
  const mountedRef = useRef(true);
  const routeRef = useRef<string | undefined>(routeChatId);
  const routeSlot = useRef(slot);
  const routeEpoch = useRef(0);
  const branchRequestSeq = useRef(0);
  const consumedDraftKey = useRef<string | null>(null);
  const snapshotVisit = useRef<string | null>(null);
  const snapshotSlot = useRef(slot);
  // The slot the shown chat was loaded for: a commit never writes that chat into another slot's snapshot.
  const chatSlot = useRef(slot);
  const snapshotRef = useRef<AskNavigationSnapshot>(emptyAskSnapshot(routeChatId ?? null));
  const previousRouteChatId = useRef(routeChatId);
  if (snapshotVisit.current !== visitId || snapshotSlot.current !== slot) {
    const stored = visitId ? visitStore.get<AskNavigationSnapshot>(visitId, slot) : undefined;
    const enteringReader = new URLSearchParams(location.search).has('thread');
    const inherited =
      enteringReader && snapshotSlot.current === slot && previousRouteChatId.current === routeChatId
        ? snapshotRef.current
        : null;
    snapshotRef.current = stored ?? inherited ?? emptyAskSnapshot(routeChatId ?? null);
    snapshotVisit.current = visitId;
    snapshotSlot.current = slot;
    if (visitId && !stored) visitStore.set(visitId, slot, snapshotRef.current);
  }
  if (!visitId && previousRouteChatId.current !== routeChatId)
    snapshotRef.current = emptyAskSnapshot(routeChatId ?? null);
  previousRouteChatId.current = routeChatId;
  const setQuestionForVisit = useCallback(
    (next: string, contact?: DraftContact | null) => {
      const selection =
        contact === null
          ? undefined
          : (contact ?? moveDraftContact(snapshotRef.current.draft, next, snapshotRef.current.contact));
      setQuestion(next);
      setDraftContact(selection);
      snapshotRef.current = editAskDraft(snapshotRef.current, next, selection);
      if (visitId) visitStore.set(visitId, slot, snapshotRef.current);
    },
    [visitId, visitStore, slot],
  );
  // A new chat or a new slot (another Contact's pane) starts a new epoch: work sent before it settles alone.
  if (routeRef.current !== routeChatId || routeSlot.current !== slot) {
    routeRef.current = routeChatId;
    routeSlot.current = slot;
    routeEpoch.current++;
  }
  const visibleChat = routeChatId !== undefined && chat?.chat.id === routeChatId ? chat : null;

  // On a route change, the URL wins over a stale chat from the last route.
  const chatIdRef = useRef<string | null>(null);
  chatIdRef.current = routeChatId ?? null;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadGeneration.current++;
      if (reloadTimer.current !== null) window.clearTimeout(reloadTimer.current);
    };
  }, []);

  const commitChat = useCallback(
    (view: ChatView | null) => {
      chatRef.current = view;
      setChat(view);
      const currentVisitId = activeVisitRef.current;
      const currentSlot = snapshotSlot.current;
      if (view && currentVisitId && currentSlot === chatSlot.current) {
        visitStore.update<AskNavigationSnapshot>(currentVisitId, currentSlot, (current) =>
          current ? { ...current, chatId: view.chat.id, headId: view.chat.headMessageId } : current,
        );
        const saved = visitStore.get<AskNavigationSnapshot>(currentVisitId, currentSlot);
        if (saved && snapshotVisit.current === currentVisitId) snapshotRef.current = saved;
      }
    },
    [visitStore],
  );

  const loadChat = useCallback(
    (id: string, lane: 'foreground' | 'background' = 'foreground') => {
      const generation = ++loadGeneration.current;
      void (lane === 'background' ? brief('background') : brief())
        .getChat(id)
        .then((view) => {
          if (!mountedRef.current || generation !== loadGeneration.current || id !== chatIdRef.current) return;
          if (view === null) {
            setError('This conversation is unavailable.');
            commitChat(null);
            bufferedEvents.current = [];
            return;
          }
          let next = view;
          let needsRefresh = false;
          const pending = bufferedEvents.current.splice(0);
          for (const event of pending) {
            const applied = applyEvent(next, event);
            next = applied.view;
            needsRefresh ||= applied.refresh;
          }
          commitChat(next);
          refreshPending.current = needsRefresh;
          if (needsRefresh && reloadTimer.current === null) {
            reloadTimer.current = window.setTimeout(() => {
              reloadTimer.current = null;
              if (mountedRef.current && id === chatIdRef.current) loadChat(id, 'background');
            }, 50);
          }
        })
        .catch((cause: unknown) => {
          if (mountedRef.current && generation === loadGeneration.current) setError(errorText(cause));
        });
    },
    [commitChat],
  );

  useEffect(() => {
    chatSlot.current = slot;
    loadGeneration.current++;
    commitChat(null);
    bufferedEvents.current = [];
    refreshPending.current = false;
    if (reloadTimer.current !== null) window.clearTimeout(reloadTimer.current);
    reloadTimer.current = null;
    setError(null);
    setQuestion(snapshotRef.current.draft);
    setDraftContact(snapshotRef.current.contact);
    setBusy(false);
    setRegenerating(false);
    branchRequestSeq.current++;
    sendingRef.current = false;
    regeneratingRef.current = false;
    if (!suspended && routeChatId !== undefined) loadChat(routeChatId);
  }, [suspended, routeChatId, slot, loadChat, commitChat]);

  // Traversal can change visits while Ask stays mounted on the same chat.
  // Only the draft changes; the active stream and its one subscription keep running.
  useEffect(() => {
    setQuestion(snapshotRef.current.draft);
    setDraftContact(snapshotRef.current.contact);
  }, [visitId, slot]);

  // A route draft (Search or the Inbox's Ask composer) belongs to Ask's page, never to an embedded host.
  useEffect(() => {
    if (embedded) return;
    const state: unknown = location.state;
    const record = typeof state === 'object' && state !== null ? (state as Record<string, unknown>) : {};
    const draft = record.draft;
    const candidate = record.contact as Partial<DraftContact> | undefined;
    const selection =
      candidate &&
      typeof candidate.contactId === 'string' &&
      typeof candidate.label === 'string' &&
      typeof candidate.offset === 'number'
        ? { contactId: candidate.contactId, label: candidate.label, offset: candidate.offset }
        : undefined;
    if (typeof draft !== 'string' || (!draft.trim() && !selection) || consumedDraftKey.current === location.key) return;
    consumedDraftKey.current = location.key;
    setQuestionForVisit(draft, selection ?? null);
    // A draft should not reappear when the user revisits this history entry.
    const remainingState =
      typeof location.state === 'object' && location.state !== null
        ? { ...(location.state as Record<string, unknown>), draft: undefined, contact: undefined }
        : { draft: undefined };
    navigate(`${location.pathname}${location.search}`, { replace: true, state: remainingState });
  }, [embedded, location.key, location.pathname, location.search, location.state, navigate, setQuestionForVisit]);

  useEffect(() => {
    if (suspended) return;
    const handle = (id: string, event: SessionEvent): void => {
      if (id !== chatIdRef.current) return;
      if (event.kind === 'tool' && event.value.toolCall.status !== 'running') refreshPending.current = true;
      const current = chatRef.current;
      if (current === null) {
        bufferedEvents.current.push(event);
        return;
      }
      const applied = applyEvent(current, event);
      if (applied.view === current && !applied.refresh) {
        // An answer this view does not hold yet (a regenerate or follow-up whose re-read is on its way, BUG-013):
        // keep its events for that read, and once it finishes, read again so a read taken earlier cannot leave it
        // shown as streaming. Another branch's answer costs one quiet read when it ends.
        if (event.kind !== 'tool' && !holdsMessage(current, event)) {
          if (bufferedEvents.current.length >= MAX_BUFFERED_EVENTS) bufferedEvents.current.shift();
          bufferedEvents.current.push(event);
          if (event.kind === 'state' && event.value.message.status !== 'streaming') loadChat(id, 'background');
        }
        return;
      }
      commitChat(applied.view);
      // An event applied to the loaded branch outranks an older read. Events
      // received before the first read are buffered instead of starving it.
      loadGeneration.current++;
      if (applied.refresh) {
        // A gap must be replayed against the fresh text. A completed tool is
        // already included in the getChat read and needs its saved copies.
        if (event.kind === 'delta') bufferedEvents.current.push(event);
        refreshPending.current = true;
        loadChat(id, 'background');
      } else if (event.kind === 'state' && event.value.message.status !== 'streaming' && refreshPending.current) {
        // A streaming delta may have made the post-tool read stale. The final
        // state is a guaranteed quiet point to fetch its newly saved copies.
        loadChat(id, 'background');
      }
    };
    const offDelta = brief().onChatDelta((event) => handle(event.chatId, { kind: 'delta', value: event }));
    const offTool = brief().onChatTool((event) => handle(event.chatId, { kind: 'tool', value: event }));
    const offState = brief().onChatState((event) => handle(event.chatId, { kind: 'state', value: event }));
    return () => {
      offDelta();
      offTool();
      offState();
    };
  }, [commitChat, loadChat, suspended]);

  // Delete from Brief (or an account Delete) accepted in any window: drop the loaded evidence at once (saved copies,
  // tool activity), discard any read already on its way, then re-read; generated questions and answers stay as they are.
  useSourceEvidencePurged((change) => {
    const current = chatRef.current;
    const id = chatIdRef.current;
    if (!current || !id || current.chat.id !== id) return;
    const next = purgeChatView(current, change);
    if (next !== current) commitChat(next);
    loadGeneration.current++;
    loadChat(id, 'background');
  });

  const answering = (visibleChat?.messages ?? []).some((message) => message.status === 'streaming');

  const send = useCallback(() => {
    const trimmed = question.trim();
    if (
      trimmed.length === 0 ||
      sendingRef.current ||
      answering ||
      (options?.windowScoped && routeChatId !== undefined && !visibleChat)
    )
      return;
    sendingRef.current = true;
    const startedEpoch = routeEpoch.current;
    const originatingVisitId = visitId;
    const sentRevision = snapshotRef.current.draftRevision;
    const sentSlot = slot;
    const sentContactId = contactId;
    const firstSend = chatIdRef.current === null;
    setBusy(true);
    setError(null);
    void brief()
      .askSend({
        chatId: chatIdRef.current,
        parentMessageId: visibleChat?.chat.headMessageId ?? null,
        ...questionWithMention(question, snapshotRef.current.contact),
        ...(attachedRecords.current?.length ? { contextRecordIds: attachedRecords.current } : {}),
        // Only a new chat links to its Contact; main refuses a Contact id beside a chat id.
        ...(firstSend && contactId !== undefined ? { contactId } : {}),
      })
      .then(({ chatId }) => {
        if (originatingVisitId) {
          visitStore.update<AskNavigationSnapshot>(originatingVisitId, sentSlot, (current) =>
            current ? acceptAskSend(current, sentRevision, chatId) : current,
          );
          const saved = visitStore.get<AskNavigationSnapshot>(originatingVisitId, sentSlot);
          if (saved && routeChatId === undefined && !embedded)
            navigation?.canonicalizeVisit(originatingVisitId, {
              screenKey: `ask:${chatId}`,
              href: `/ask/${encodeURIComponent(chatId)}${location.search}`,
            });
          const ownsSnapshot =
            saved !== undefined &&
            mountedRef.current &&
            snapshotVisit.current === originatingVisitId &&
            snapshotSlot.current === sentSlot;
          // A late acknowledgement never moves the active screen: the visit that sent keeps its record.
          if (!ownsSnapshot) return;
          snapshotRef.current = saved;
          setQuestion(saved.draft);
          setDraftContact(saved.contact);
        }
        if (!mountedRef.current || startedEpoch !== routeEpoch.current) return;
        if (!originatingVisitId && snapshotRef.current.draftRevision === sentRevision) {
          snapshotRef.current = acceptAskSend(snapshotRef.current, sentRevision, chatId);
          setQuestion('');
          setDraftContact(undefined);
        }
        // An embedded host owns which chat it shows: it gets the new chat and the visit keeps its address. A host now
        // showing another slot or Contact does not; main holds the link, and its linked chats read shows it there.
        if (embedded) {
          if (snapshotSlot.current !== sentSlot || contactIdRef.current !== sentContactId) return;
          if (routeChatId === undefined) onCreatedRef.current?.(chatId);
          else loadChat(chatId);
        } else if (routeChatId === undefined && !originatingVisitId) navigate(`/ask/${encodeURIComponent(chatId)}`);
        else if (routeChatId !== undefined) loadChat(chatId);
      })
      .catch((cause: unknown) => {
        if (mountedRef.current && startedEpoch === routeEpoch.current) setError(errorText(cause));
      })
      .finally(() => {
        if (startedEpoch === routeEpoch.current) {
          sendingRef.current = false;
          if (mountedRef.current) setBusy(false);
        }
      });
  }, [
    answering,
    visibleChat,
    loadChat,
    navigate,
    navigation,
    question,
    routeChatId,
    visitId,
    visitStore,
    location.search,
    slot,
    embedded,
    contactId,
  ]);

  const switchBranch = useCallback(
    (messageId: string, delta: -1 | 1) => {
      const id = chatIdRef.current;
      if (id === null) return;
      loadGeneration.current++;
      const startedEpoch = routeEpoch.current;
      const sequence = ++branchRequestSeq.current;
      void brief()
        .switchBranch({ chatId: id, messageId, delta })
        .then((view) => {
          if (
            mountedRef.current &&
            startedEpoch === routeEpoch.current &&
            sequence === branchRequestSeq.current &&
            view !== null
          ) {
            loadGeneration.current++;
            bufferedEvents.current = [];
            commitChat(view);
          }
        })
        .catch((cause: unknown) => {
          if (mountedRef.current && startedEpoch === routeEpoch.current && sequence === branchRequestSeq.current)
            setError(errorText(cause));
        });
    },
    [commitChat],
  );

  const stop = useCallback((assistantMessageId: string) => {
    const startedEpoch = routeEpoch.current;
    void brief()
      .askCancel({ assistantMessageId })
      .catch((cause: unknown) => {
        if (mountedRef.current && startedEpoch === routeEpoch.current) setError(errorText(cause));
      });
  }, []);

  const regenerate = useCallback(
    (parentMessageId: string | null) => {
      if (parentMessageId === null || regeneratingRef.current) return;
      regeneratingRef.current = true;
      const startedEpoch = routeEpoch.current;
      setRegenerating(true);
      setError(null);
      void brief()
        .askRegenerate({ userMessageId: parentMessageId })
        .then(() => {
          if (mountedRef.current && startedEpoch === routeEpoch.current && chatIdRef.current !== null)
            loadChat(chatIdRef.current);
        })
        .catch((cause: unknown) => {
          if (mountedRef.current && startedEpoch === routeEpoch.current) setError(errorText(cause));
        })
        .finally(() => {
          if (startedEpoch === routeEpoch.current) {
            regeneratingRef.current = false;
            if (mountedRef.current) setRegenerating(false);
          }
        });
    },
    [loadChat],
  );

  return {
    chat: visibleChat,
    retryLoad: () => {
      if (routeChatId === undefined) return;
      setError(null);
      loadChat(routeChatId);
    },
    question,
    draftContact,
    setQuestion: setQuestionForVisit,
    busy,
    error,
    regenerating,
    answering,
    send,
    switchBranch,
    stop,
    regenerate,
  };
}
