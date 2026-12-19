/**
 * /ask — ask a question about your own mail, messages, notes, meetings and
 * contacts (tool-driven since mcp-tool-ask).
 *
 *   compose ─▶ askSend ─▶ the selected model calls Brief's tools, then answers
 *                             │
 *   main streams and saves; this page applies:
 *
 *     brief:chat-tool    a tool call started or finished: upsert it by id
 *     brief:chat-delta   text by OFFSET
 *       delta.offset === text.length   append                     the normal case
 *       delta.offset <  text.length    ignore, already have it    a repeat
 *       delta.offset >  text.length    refetch getChat            a gap
 *     brief:chat-state   the finished message
 *
 * Main serves a streaming message's LIVE text from getChat (D64), so reopening
 * a chat mid-answer lands exactly on the next delta instead of chasing a row
 * that is up to 500 ms behind. There is no source review: the model finds its
 * own sources, and each record it received is a saved copy on the answer.
 *
 * Chat layout (search-ask-together): the thread scrolls above a pinned
 * question box, opens at the newest turn and follows a streaming answer until
 * the user scrolls up (lib/useStickToBottom.ts). Enter sends a follow-up on
 * the displayed branch, Shift+Enter starts a new line, ⌘↵ also sends; while
 * an answer streams the box keeps typing but offers Stop instead of Ask.
 * A chat reached from Search (`?q=`, lib/searchAskLink.ts) keeps its query
 * context in the address and shows its Search provenance.
 *
 * Ask has one layout: the first question is the title. The retired Files view
 * (`?view=files`) is dropped from the address on arrival, sending nothing
 * (polish-manuscript-red-screens).
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { CitationPreviewProvider } from '../components/ask/CitationPreview.js';
import { ToolActivityChoicesProvider } from '../components/ask/AnswerPresentation.js';
import { AskThreadPane } from '../components/ask/AskThreadPane';
import '../styles/inbox.css';
import '../styles/ask.css';
import { routeLabel } from '../components/ask/AnswerMessage.js';
import { ASK_COPY, AskComposer } from '../components/ask/AskComposer.js';
import { AskQuestionText, AskTurns } from '../components/ask/AskTurns.js';
import { citationMapsByAnswer } from '../components/ask/citationMaps.js';
import { formatListDate } from '../lib/listDate.js';
import type { ChatMessage, ChatToolCall } from '../../../shared/web/types.js';
import { useAskSession } from '../lib/useAskSession.js';
import { useStickToBottom } from '../lib/useStickToBottom.js';
import { searchAskOf } from '../lib/searchAskLink.js';
import {
  useNavigationNavigate,
  useOptionalNavigationHistory,
  useNavigationVisitStore,
} from '../lib/navigationHistoryContext.js';
import { ASK_VISIT_SLOT } from '../lib/askNavigationState.js';
import type { AskNavigationSnapshot, NavigationViewAnchor } from '../lib/askNavigationState.js';
import { SOURCE_STYLES, UNKNOWN_SOURCE_STYLE } from '../components/contentSourceStyles.js';
import { ChatsColumn } from '../components/ChatsColumn.js';
import { Button, IconButton } from '../components/ui/button';
import { Icon } from '../components/ui/Icon';
import { useAskReadiness } from '../lib/useAskReadiness.js';

export { applyDelta, upsertToolCall } from '../lib/askSessionRules.js';
export { ASK_COPY, composerCaption } from '../components/ask/AskComposer.js';
export { copyText } from '../components/ask/AskTurns.js';
export { citationMapsByAnswer } from '../components/ask/citationMaps.js';

export function AskPage(): JSX.Element {
  const location = useLocation();
  const { chatId } = useParams<{ chatId: string }>();
  const [historyEmpty, setHistoryEmpty] = useState(false);
  const newConversation = new URLSearchParams(location.search).get('new') === '1';
  const navigateUpdate = useNavigationNavigate('update');
  const navigateDrilldown = useNavigationNavigate('drilldown');
  const navigation = useOptionalNavigationHistory();
  const visitStore = useNavigationVisitStore();
  const searchLink = searchAskOf(location.search);
  const fromSearch = searchLink.q;
  const session = useAskSession();
  const readiness = useAskReadiness();
  const { chat, question, setQuestion, busy, error, answering } = session;
  const threadParams = new URLSearchParams(location.search);
  const threadItem = threadParams.get('thread');
  const threadRecord = threadParams.get('threadRecord');
  const threadOpen = !!threadItem;
  const paneKey = `${navigation?.visitId ?? location.key}:${chatId ?? ''}`;
  const [collapsedPane, setCollapsedPane] = useState<string | null>(null);
  const paneCollapsed = !threadOpen && collapsedPane === paneKey;
  const listRef = useRef<HTMLDivElement>(null);
  const collapseButton = useRef<HTMLButtonElement>(null);
  const focusPane = useRef(false);
  const threadRef = useRef<HTMLDivElement>(null);
  const streamingAnswer = chat?.messages.find((message) => message.status === 'streaming');
  useStickToBottom(
    threadRef,
    `${chat?.chat.id ?? ''}:${chat?.chat.headMessageId ?? ''}`,
    chat?.messages.map((message) => `${message.id}:${message.content.length}`).join('|') ?? '',
    !paneCollapsed,
  );
  const activator = useRef<HTMLAnchorElement | null>(null);
  const readingAnchor = useRef<{ node: HTMLElement; viewportTop: number } | null>(null);
  const readingWidth = useRef(0);
  const restoredScrollTop = useRef<number | null>(null);
  const pendingCitation = useRef<{ fromVisit: string | null; itemId: string } | null>(null);
  const readingVisit = useRef(navigation?.visitId ?? null);
  if (readingVisit.current !== (navigation?.visitId ?? null)) {
    const preserveClickedAnchor =
      pendingCitation.current?.fromVisit === readingVisit.current &&
      pendingCitation.current.itemId === threadItem &&
      readingAnchor.current?.node.isConnected;
    pendingCitation.current = null;
    readingVisit.current = navigation?.visitId ?? null;
    if (!preserveClickedAnchor) readingAnchor.current = null;
    readingWidth.current = 0;
    restoredScrollTop.current = null;
  }
  const blockSelector =
    '.markdown-viewer p, .markdown-viewer h1, .markdown-viewer h2, .markdown-viewer h3, .markdown-viewer li, .markdown-viewer pre, .markdown-viewer table, .ask-question';
  const restoreReading = () => {
    const anchor = readingAnchor.current,
      scroll = threadRef.current;
    if (!chat || !scroll || scroll.getBoundingClientRect().height === 0) return;
    if (anchor?.node.isConnected) scroll.scrollTop += anchor.node.getBoundingClientRect().top - anchor.viewportTop;
    else if (navigation) {
      const saved = visitStore.get<AskNavigationSnapshot>(navigation.visitId, ASK_VISIT_SLOT)?.anchor;
      if (saved) {
        const turn = [...scroll.querySelectorAll<HTMLElement>('[data-ask-message-id]')].find(
          (el) => el.dataset.askMessageId === saved.messageId,
        );
        const node = saved.blockIndex < 0 ? turn : turn?.querySelectorAll<HTMLElement>(blockSelector)[saved.blockIndex];
        if (node)
          scroll.scrollTop += node.getBoundingClientRect().top - scroll.getBoundingClientRect().top - saved.viewportTop;
        else {
          scroll.scrollTop = scroll.scrollHeight;
          visitStore.update<AskNavigationSnapshot>(navigation.visitId, ASK_VISIT_SLOT, (current) =>
            current ? { ...current, anchor: null } : current,
          );
        }
      }
    }
    restoredScrollTop.current = scroll.scrollTop;
    readingWidth.current = scroll.clientWidth;
  };
  const rememberReading = (preferred?: HTMLElement | null) => {
    const scroll = threadRef.current;
    if (!scroll || scroll.getBoundingClientRect().height === 0) return;
    if (!preferred && restoredScrollTop.current === scroll.scrollTop) return;
    restoredScrollTop.current = null;
    if (readingWidth.current && readingWidth.current !== scroll.clientWidth) {
      restoreReading();
      return;
    }
    readingWidth.current = scroll.clientWidth;
    const top = scroll.getBoundingClientRect().top;
    const blocks = [...scroll.querySelectorAll<HTMLElement>(blockSelector)];
    const node =
      preferred ??
      (blocks.length ? blocks : [...scroll.querySelectorAll<HTMLElement>('.ask-turn')]).find(
        (el) => el.getBoundingClientRect().bottom > top,
      );
    readingAnchor.current = node ? { node, viewportTop: node.getBoundingClientRect().top } : null;
    if (node && navigation) {
      const turn = node.closest<HTMLElement>('[data-ask-message-id]');
      if (turn?.dataset.askMessageId) {
        const anchor: NavigationViewAnchor = {
          messageId: turn.dataset.askMessageId,
          blockIndex: [...turn.querySelectorAll<HTMLElement>(blockSelector)].indexOf(node),
          viewportTop: node.getBoundingClientRect().top - scroll.getBoundingClientRect().top,
        };
        visitStore.update<AskNavigationSnapshot>(navigation.visitId, ASK_VISIT_SLOT, (current) =>
          current ? { ...current, anchor } : current,
        );
      }
    }
  };
  const selectThread = (itemId: string | null, recordId?: string, preferred?: HTMLElement | null) => {
    rememberReading(preferred);
    const params = new URLSearchParams(location.search);
    if (itemId) params.set('thread', itemId);
    else params.delete('thread');
    if (recordId) params.set('threadRecord', recordId);
    else params.delete('threadRecord');
    const search = params.toString();
    const href = `${location.pathname}${search ? `?${search}` : ''}`;
    if (itemId && itemId !== threadItem) navigateDrilldown(href, { state: location.state });
    else navigateUpdate(href, { replace: true, state: location.state });
  };
  useLayoutEffect(() => {
    restoreReading();
    pendingCitation.current = null;
  }, [threadOpen, chat?.chat.id, chat?.chat.headMessageId, navigation?.visitId]);
  useLayoutEffect(() => {
    if (paneCollapsed) {
      const list = listRef.current;
      (list?.querySelector<HTMLElement>('a[aria-current="page"]') ?? list?.querySelector('h2'))?.focus();
    } else if (focusPane.current) {
      focusPane.current = false;
      restoreReading();
      collapseButton.current?.focus({ preventScroll: true });
    }
  }, [paneCollapsed]);
  useLayoutEffect(() => {
    const scroll = threadRef.current;
    if (!scroll || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (scroll.clientWidth !== readingWidth.current) restoreReading();
    });
    observer.observe(scroll);
    return () => observer.disconnect();
  }, [chat?.chat.id, chat?.chat.headMessageId]);
  const wasThreadOpen = useRef(threadOpen);
  useEffect(() => {
    if (wasThreadOpen.current && !threadOpen) {
      if (activator.current?.isConnected) activator.current.focus({ preventScroll: true });
      else threadRef.current?.focus({ preventScroll: true });
    }
    wasThreadOpen.current = threadOpen;
  }, [threadOpen]);
  // A saved address from the retired Files view opens the same chat in Ask's one layout.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (!params.has('view')) return;
    params.delete('view');
    const search = params.toString().replace(/\+/g, '%20');
    navigateUpdate(`${location.pathname}${search ? `?${search}` : ''}`, { replace: true, state: location.state });
  }, [location.pathname, location.search, location.state, navigateUpdate]);

  const messages: ChatMessage[] = chat?.messages ?? [];
  const items = chat?.items ?? [];
  const firstQuestion = messages.find((message) => message.role === 'user');
  useEffect(() => {
    if (!threadOpen && firstQuestion?.content) navigation?.setLabel(`Ask: ${firstQuestion.content}`);
  }, [threadOpen, firstQuestion?.content, navigation?.setLabel]);
  const firstAnswer = messages.find((message) => message.role === 'assistant');
  const branchMessageIds = new Set(messages.map((message) => message.id));
  const branchItems = items.filter((item) => branchMessageIds.has(item.messageId));
  const sourceNames = [
    ...new Set(
      branchItems.map(
        (item) => (SOURCE_STYLES[item.entry.source as keyof typeof SOURCE_STYLES] ?? UNKNOWN_SOURCE_STYLE).label,
      ),
    ),
  ];
  const listNames = (names: string[]): string =>
    new Intl.ListFormat('en-GB', { style: 'long', type: 'conjunction' }).format(names);
  // The scope line (polish-manuscript-red-screens): what the model read, the backend that answered, and when it was asked.
  const route = firstAnswer ? routeLabel(firstAnswer) : null;
  const asked = firstQuestion ? formatListDate(firstQuestion.createdAt, false, Date.now()) : null;
  const scope =
    chat === null
      ? 'Ask uses the backend selected in Settings after you send a question.'
      : [
          branchItems.length > 0
            ? `Read ${branchItems.length} ${branchItems.length === 1 ? 'record' : 'records'} across ${listNames(sourceNames)}`
            : 'No saved source copies on this branch',
          route,
          asked,
        ]
          .filter(Boolean)
          .join(' · ');
  const citationBranch = JSON.stringify(messages.map(({ id, role }) => [id, role]));
  const citationMaps = useMemo(
    () => citationMapsByAnswer(messages, items, undefined, chat?.files),
    [citationBranch, items, chat?.files],
  );
  const callsByMessage = new Map<string, ChatToolCall[]>();
  for (const call of chat?.toolCalls ?? [])
    callsByMessage.set(call.messageId, [...(callsByMessage.get(call.messageId) ?? []), call]);

  const showComposer = !chatId || chat !== null;
  const firstQuestionPane = !chatId && chat === null;
  const composer = (
    <AskComposer
      value={question}
      contact={session.draftContact}
      onChange={setQuestion}
      onSend={session.send}
      onStop={() => {
        if (streamingAnswer) session.stop(streamingAnswer.id);
      }}
      streaming={answering && streamingAnswer !== undefined}
      busy={busy}
      readiness={readiness}
      placeholder={firstQuestionPane ? ASK_COPY.placeholder : 'Ask a follow-up...'}
      focusOnEmpty
      focusOnOpen={firstQuestionPane && (historyEmpty || newConversation || fromSearch !== null)}
      error={error}
    />
  );
  const collapseConversation = (): void => {
    rememberReading();
    setCollapsedPane(paneKey);
  };
  const reopenConversation = (): void => {
    focusPane.current = true;
    setCollapsedPane(null);
  };
  const reading = !paneCollapsed && (chatId || newConversation || historyEmpty || fromSearch !== null);

  return (
    <main className={`page page--ask brief-ask${threadOpen ? ' brief-ask--thread-open' : ''}`} data-testid="ask-page">
      <div
        className={`brief-pane-layout brief-ask__layout${threadOpen ? ' brief-reader-workspace brief-reader-workspace--open' : ' assistant-workspace brief-inbox__workspace'}${reading ? ' assistant-workspace--reading' : ''}${paneCollapsed ? ' assistant-workspace--collapsed' : ''}`}
      >
        <div className="assistant-workspace__list" hidden={threadOpen} ref={listRef}>
          <ChatsColumn
            onEmptyChange={setHistoryEmpty}
            collapsedConversation={paneCollapsed && chatId ? { id: chatId, reopen: reopenConversation } : undefined}
            onNewConversation={() => {
              if (firstQuestionPane) setQuestion('', null);
              navigateDrilldown('/ask?new=1');
            }}
          />
        </div>
        <div
          id="assistant-conversation"
          className="brief-pane-layout__primary brief-ask__primary"
          hidden={paneCollapsed}
        >
          {firstQuestionPane ? (
            <div className="assistant-first-question">
              <h1>Ask a question</h1>
              <p>
                Ask about your connected mail, messages, notes, meetings, and contacts. Brief links to the records it
                uses.
              </p>
              <p className="brief-ask__scope" data-testid="ask-scope">
                {ASK_COPY.scope}
              </p>
              {composer}
            </div>
          ) : (
            <>
              <header className={`brief-ask__header${fromSearch !== null ? ' brief-ask__header--from-search' : ''}`}>
                <div className="brief-ask__heading">
                  {fromSearch !== null && (
                    <span className="brief-ask__eyebrow" data-testid="ask-from-search">
                      Asked from Search
                    </span>
                  )}
                  <h1>{firstQuestion ? <AskQuestionText message={firstQuestion} /> : 'Conversation'}</h1>
                  <p className="brief-ask__scope" data-testid="ask-scope">
                    {ASK_COPY.scope}
                  </p>
                </div>
                {!threadOpen && (
                  <IconButton
                    ref={collapseButton}
                    variant="ghost"
                    size="compact"
                    label="Collapse conversation"
                    aria-controls="assistant-conversation"
                    aria-expanded
                    onClick={collapseConversation}
                  >
                    <Icon name="right_panel_close" size={18} />
                  </IconButton>
                )}
              </header>
              {!showComposer &&
                (error ? (
                  <p role="alert" className="assistant-reader__status">
                    {error}{' '}
                    <Button variant="ghost" size="compact" onClick={session.retryLoad}>
                      Retry
                    </Button>
                  </p>
                ) : (
                  <p role="status" className="assistant-reader__status">
                    Loading conversation…
                  </p>
                ))}
              {showComposer && (
                <>
                  {/* Tool activity choices outlive the remount below (refine-contact-ask-presentation D3). */}
                  <ToolActivityChoicesProvider>
                    <CitationPreviewProvider
                      key={`${chat?.chat.id ?? ''}:${chat?.chat.headMessageId ?? ''}`}
                      maps={citationMaps}
                      readingRef={threadRef}
                      onOpenThread={(itemId, anchor) => {
                        activator.current = anchor;
                        pendingCitation.current =
                          itemId !== threadItem ? { fromVisit: navigation?.visitId ?? null, itemId } : null;
                        selectThread(itemId, undefined, anchor.closest<HTMLElement>('p, li, pre, table, h1, h2, h3'));
                      }}
                    >
                      <div
                        className="brief-ask__thread-scroll"
                        ref={threadRef}
                        data-testid="ask-thread-scroll"
                        tabIndex={-1}
                        onScroll={() => rememberReading()}
                      >
                        <AskTurns
                          session={session}
                          citationMaps={citationMaps}
                          skipFirstQuestion
                          onBranch={() => selectThread(null)}
                        />

                        {messages.length === 0 && <p className="ask-empty">{ASK_COPY.emptyChat}</p>}
                        {firstAnswer !== undefined && (
                          <details className="brief-ask__answer-details">
                            <summary>Expand answer context</summary>
                            <div>
                              <p>{scope}</p>
                              <p>
                                {firstAnswer.status === 'streaming'
                                  ? 'This answer is still being written.'
                                  : 'This is the answer Brief saved after your question.'}{' '}
                                {branchItems.length} {branchItems.length === 1 ? 'source copy is' : 'source copies are'}{' '}
                                retained with this answer. Open a citation to inspect current content or view its saved
                                copy.
                              </p>
                              <p>
                                {(callsByMessage.get(firstAnswer.id) ?? []).length} tool{' '}
                                {(callsByMessage.get(firstAnswer.id) ?? []).length === 1 ? 'call is' : 'calls are'}{' '}
                                recorded for this answer.
                              </p>
                            </div>
                          </details>
                        )}
                      </div>
                    </CitationPreviewProvider>
                  </ToolActivityChoicesProvider>
                  <div className="assistant-follow-up">{composer}</div>
                </>
              )}
            </>
          )}
        </div>
        {threadItem && chat?.chat.headMessageId && (
          <AskThreadPane
            sourceOnBranch={
              branchMessageIds.has(chat.chat.headMessageId) && branchItems.some((item) => item.id === threadItem)
            }
            selection={{
              chatId: chat.chat.id,
              itemId: threadItem,
              headMessageId: chat.chat.headMessageId,
              ...(threadRecord ? { recordId: threadRecord } : {}),
            }}
            onSelect={(id) => selectThread(threadItem, id)}
            onClose={() => selectThread(null)}
          />
        )}
      </div>
    </main>
  );
}
