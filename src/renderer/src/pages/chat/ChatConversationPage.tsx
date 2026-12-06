import { Button } from '../../components/ui/button';
import { brief } from '../../lib/brief.js';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useParams, useSearchParams } from 'react-router-dom';
import { RootLink as Link } from '../../components/NavigationLink.js';
import {
  useNavigationVisitState,
  useOptionalNavigationHistory,
  useNavigationNavigate,
} from '../../lib/navigationHistoryContext.js';
import {
  conversationHref,
  isChatSource,
  validConversationRef,
  type ChatHistoryRequest,
  type SourceConversation,
  type SourceConversationRef,
} from '../../../../shared/web/chat';
import { useChatState } from '../../lib/chatState';
import { ChatHistoryList } from '../../components/chat/ChatHistoryList';
import { CHAT_REPLY_FOCUS_VISIT_SLOT, needsChatReplyFocus } from '../../components/chat/ChatComposer';
import { ConversationComposer } from '../../components/chat/ConversationComposer';
import { ChatSourceNotice } from '../../components/chat/ChatSourceNotice';
import { SourceLogo } from '../../components/ui/SourceLogo';
import { Icon } from '../../components/ui/Icon';
import { CHAT_SOURCE_LABELS } from '../../components/chat/ChatSourceSelector';
import { ChatFavoriteButton } from '../../components/chat/ChatFavoriteButton';
import { SlackThreadPane } from '../../components/chat/SlackThreadPane';
import type { WhatsappQuoteRef } from '../../../../shared/web/whatsappSend';
export function ChatConversationPage(): JSX.Element {
  const location = useLocation(),
    replyFocus: unknown = (location.state as { chatReplyFocus?: unknown } | null)?.chatReplyFocus,
    replyQuote: unknown = (location.state as { whatsappQuote?: unknown } | null)?.whatsappQuote;
  const { accountId, nativeId } = useParams(),
    [query] = useSearchParams(),
    source = query.get('source');
  if (
    !isChatSource(source) ||
    !accountId ||
    !nativeId ||
    !validConversationRef({ source, accountId, nativeConversationId: nativeId })
  )
    return (
      <main className="chat-page chat-page-content">
        <h1>Conversation unavailable</h1>
        <p>The source, account or conversation address is invalid.</p>
        <Link to="/chat">Back to Chat</Link>
      </main>
    );
  const ref = { source, accountId, nativeConversationId: nativeId },
    parent = source === 'whatsapp' ? null : query.get('parent'),
    message = query.get('message');
  return (
    <Conversation
      key={JSON.stringify(ref)}
      conversation={ref}
      parent={parent}
      message={message}
      replyFocus={typeof replyFocus === 'string' ? replyFocus : undefined}
      replyQuote={
        source === 'whatsapp' && replyQuote && typeof replyQuote === 'object' ? (replyQuote as WhatsappQuoteRef) : null
      }
    />
  );
}
function Conversation({
  conversation: ref,
  parent,
  message,
  replyFocus,
  replyQuote,
}: {
  conversation: SourceConversationRef;
  parent: string | null;
  message: string | null;
  replyFocus?: string | undefined;
  replyQuote: WhatsappQuoteRef | null;
}): JSX.Element {
  const navigationHistory = useOptionalNavigationHistory();
  const navigate = useNavigationNavigate('update');
  const [consumedReplyFocus] = useNavigationVisitState<string>(CHAT_REPLY_FOCUS_VISIT_SLOT);
  const { revision, refresh } = useChatState(),
    [metadata, setMetadata] = useState<SourceConversation | null>(null),
    [error, setError] = useState(''),
    [mainAround, setMainAround] = useState<string | null>(null),
    [resolved, setResolved] = useState(''),
    [resolvedParent, setResolvedParent] = useState<string | null>(parent),
    selection = JSON.stringify([parent, message]),
    initialResolution = useRef(true);
  useEffect(() => {
    if (metadata?.label) navigationHistory?.setLabel(metadata.label);
  }, [metadata?.label, navigationHistory?.setLabel]);
  useEffect(() => {
    let current = true;
    void brief()
      .chatHistory({ conversation: ref, limit: 1 })
      .then((history) => {
        if (current) {
          setMetadata(history.conversation);
          setError('');
        }
      })
      .catch((failure: unknown) => {
        if (current) {
          const code = failure instanceof Error ? failure.message : '';
          if (
            ['chat-account-removing', 'chat-conversation-missing', 'unknown-account', 'invalid-chat-account'].some(
              (c) => code.includes(c),
            )
          )
            setMetadata(null);
          setError('Conversation unavailable. It may have been removed or its import may need attention.');
        }
      });
    return () => {
      current = false;
    };
  }, [revision]);
  useEffect(() => {
    let current = true;
    setResolved('');
    const resolve = async (): Promise<void> => {
      const discussion = parent ? await brief().chatDiscussionState({ ...ref, parentId: parent }) : null;
      const id =
        discussion && ref.source === 'slack' ? await brief().chatNativeRecord(ref, discussion.parentId) : message;
      if (current) {
        setResolvedParent(discussion?.parentId ?? null);
        if (initialResolution.current || (!parent && message)) setMainAround(id);
        initialResolution.current = false;
        setResolved(selection);
      }
    };
    void resolve().catch(() => {
      if (current) setError('Could not open the selected message.');
    });
    return () => {
      current = false;
    };
  }, [selection]);
  const narrow = useNarrowDiscussion();
  const mainRequest: ChatHistoryRequest = { conversation: ref, ...(mainAround ? { aroundId: mainAround } : {}) };
  const activeParent = resolved === selection ? resolvedParent : null;
  const timeline = ref.source === 'slack' || ref.source === 'whatsapp';
  const sourceNotice = metadata && (
    <ChatSourceNotice source={ref.source} summary={metadata.coverage} conversation={metadata} />
  );
  const attention =
    !!metadata && (!metadata.enabled || metadata.unavailable || !!metadata.refusal || !!metadata.coverage?.linkLost);
  const heading = (
    <header className="chat-page-header chat-conversation-header">
      {ref.source === 'slack' && metadata?.kind === 'group' && (
        <span className="chat-conversation-header__group" aria-hidden="true">
          <Icon name="group" />
        </span>
      )}
      <div className="chat-conversation-header__identity">
        <h1>{metadata?.label ?? 'Conversation'}</h1>
        <p className="chat-conversation-header__source">
          <SourceLogo source={ref.source} size={14} />
          {CHAT_SOURCE_LABELS[ref.source]} ·{' '}
          {metadata?.kind === 'group'
            ? activeParent
              ? 'Group DM'
              : 'Group conversation'
            : metadata?.kind === 'direct'
              ? 'Direct conversation'
              : 'Channel'}
        </p>
      </div>
      <div className="chat-conversation-header__controls">
        {timeline && sourceNotice && !attention && (
          <details className="chat-conversation-header__coverage">
            <summary title="Import coverage" aria-label="Import coverage">
              <Icon name="info" size={16} />
            </summary>
            {sourceNotice}
          </details>
        )}
        <ChatFavoriteButton target={{ kind: 'conversation', conversation: ref }} />
      </div>
    </header>
  );
  return (
    <main
      className={`chat-page chat-conversation-page${activeParent ? ' chat-conversation-page--thread' : ''}`}
      data-source={ref.source}
      data-quote-active={!!replyQuote || undefined}
    >
      {!activeParent && heading}
      {!activeParent && (!timeline || attention) && sourceNotice}
      {error && (
        <div role="alert" className="chat-page-content">
          <p>{error}</p>
          <Button onClick={refresh}>Retry</Button>
          <Link to="/chat/sources">Review sources</Link>
        </div>
      )}
      {metadata && (
        <div className="chat-conversation-columns">
          <section
            className="chat-conversation-main"
            aria-label="Conversation messages"
            hidden={!!activeParent && narrow}
          >
            {activeParent && heading}
            {activeParent && (!timeline || attention) && sourceNotice}
            <ChatHistoryList
              key={`${navigationHistory?.visitId ?? ''}:${JSON.stringify(mainRequest)}`}
              request={mainRequest}
              selectedParentId={activeParent}
              visitId={navigationHistory?.visitId}
              autoFocus={(!activeParent || !narrow) && !needsChatReplyFocus(replyFocus, consumedReplyFocus)}
            />
            <ConversationComposer
              key="main-draft"
              conversation={ref}
              parent={null}
              focusRequest={parent ? undefined : replyFocus}
              replyQuote={parent ? null : replyQuote}
              imessageService={metadata.imessageService ?? null}
              conversationLabel={{ conversation: metadata, label: metadata.label }}
              timeline={timeline}
            />
          </section>
          {activeParent && (
            <SlackThreadPane
              key={`${navigationHistory?.visitId ?? ''}:${activeParent}`}
              conversation={ref}
              parentId={activeParent}
              focusedRecordId={message}
              conversationLabel={metadata.label}
              visitId={navigationHistory?.visitId}
              autoFocus={!needsChatReplyFocus(replyFocus, consumedReplyFocus)}
              focusRequest={replyFocus}
              onClose={() => navigate(conversationHref(ref), { replace: true })}
            />
          )}
        </div>
      )}
      {!metadata && !error && (
        <p role="status" className="chat-page-content">
          Loading conversation…
        </p>
      )}
    </main>
  );
}

/** Hidden compact panes unmount their reader so its media grants and acquisition leave with it. */
function useNarrowDiscussion(): boolean {
  const [narrow, setNarrow] = useState(() => window.matchMedia?.('(max-width: 900px)').matches ?? false);
  useEffect(() => {
    const query = window.matchMedia?.('(max-width: 900px)');
    if (!query) return;
    const changed = (): void => setNarrow(query.matches);
    changed();
    query.addEventListener('change', changed);
    return () => query.removeEventListener('change', changed);
  }, []);
  return narrow;
}
