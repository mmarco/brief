import { PaneMediaPreview } from '../../components/content-detail/PaneMediaPreview';
import { Button } from '../../components/ui/button';
import { brief } from '../../lib/brief.js';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useParams, useSearchParams } from 'react-router-dom';
import { ContactOrigin, RootLink as Link } from '../../components/NavigationLink.js';
import { directPartner, type DirectPartner } from '../../components/content-detail/unresolvedParty';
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
import { DmHeading } from '../../components/chat/DmHeading';
import { CHAT_REPLY_FOCUS_VISIT_SLOT, needsChatReplyFocus } from '../../components/chat/ChatComposer';
import { ConversationComposer } from '../../components/chat/ConversationComposer';
import { ChatSourceNotice } from '../../components/chat/ChatSourceNotice';
import { SourceLogo } from '../../components/ui/SourceLogo';
import { Icon } from '../../components/ui/Icon';
import { CHAT_SOURCE_LABELS } from '../../components/chat/ChatSourceSelector';
import { ChatFavoriteButton } from '../../components/chat/ChatFavoriteButton';
import { SlackThreadPane } from '../../components/chat/SlackThreadPane';
import { TeamsChatProvider } from '../../components/chat/teamsChat';
import { TeamsConversationControls } from '../../components/chat/TeamsConversationControls';
import type { WhatsappQuoteRef } from '../../../../shared/web/whatsappSend';
import { useConversationSends, type ConversationSend } from '../../lib/useConversationSends';
import { useSendActions, useSlackSendAgainDraft } from '../../lib/useSendActions';
import { SentMessageState } from '../../components/chat/SentMessageState';
import { PendingSendView } from '../../components/chat/PendingSendView';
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
  if (source === 'teams')
    return (
      <TeamsConversationLink
        key={JSON.stringify(ref)}
        link={ref}
        parent={parent}
        message={message}
        replyFocus={typeof replyFocus === 'string' ? replyFocus : undefined}
      />
    );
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
    // Brief holds no catalog row for this conversation yet: a brand-new chat that a send from Brief opened (D5).
    [missing, setMissing] = useState(false),
    // The other person of a direct conversation, from the newest held message; its title previews them.
    [partner, setPartner] = useState<DirectPartner | null>(null),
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
          setMissing(false);
          setPartner(history.conversation.kind === 'direct' ? directPartner(history.messages[0]) : null);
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
          setMissing(code.includes('chat-conversation-missing'));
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
      // A Slack or Teams thread centers the conversation on its root, which the thread pane shows beside it.
      const id =
        discussion && (ref.source === 'slack' || ref.source === 'teams')
          ? await brief().chatNativeRecord(ref, discussion.parentId)
          : message;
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
  const sends = useConversationSends(ref);
  const slackDraft = useSlackSendAgainDraft(ref, null, revision);
  const { error: sendError, actionsFor } = useSendActions(ref.source, ref.accountId, slackDraft?.id ?? null);
  const sendState = (send: ConversationSend): JSX.Element => (
    <SentMessageState
      send={send}
      {...actionsFor(send)}
      {...(send.source === 'slack' && slackDraft ? { draftVersion: slackDraft.revision } : {})}
    />
  );
  // A conversation with no catalog row yet shows only the sends to it, under the destination they name.
  const pendingOnly = !metadata && missing && sends.length > 0;
  const destination = useSendDestination(pendingOnly ? sends.at(-1) : undefined, ref);
  useEffect(() => {
    if (pendingOnly && destination) navigationHistory?.setLabel(destination);
  }, [pendingOnly, destination, navigationHistory?.setLabel]);
  const narrow = useNarrowDiscussion();
  const mainRequest: ChatHistoryRequest = { conversation: ref, ...(mainAround ? { aroundId: mainAround } : {}) };
  const activeParent = resolved === selection ? resolvedParent : null;
  const timeline = ref.source === 'slack' || ref.source === 'whatsapp' || ref.source === 'teams';
  const sourceNotice = metadata && (
    <ChatSourceNotice source={ref.source} summary={metadata.coverage} conversation={metadata} />
  );
  const attention = !!metadata && (!metadata.enabled || metadata.unavailable || !!metadata.refusal);
  const heading = (
    <header className="chat-page-header chat-conversation-header">
      {ref.source === 'slack' && metadata?.kind === 'group' && (
        <span className="chat-conversation-header__group" aria-hidden="true">
          <Icon name="group" />
        </span>
      )}
      <div className="chat-conversation-header__identity">
        <h1>
          <ContactOrigin.Provider value={ref}>
            <DmHeading
              title={metadata?.label ?? (pendingOnly ? destination : null) ?? 'Conversation'}
              participants={metadata?.headingParticipants}
              tail={metadata?.headingTail}
              partner={metadata ? partner : null}
            />
          </ContactOrigin.Provider>
        </h1>
        <p className="chat-conversation-header__source">
          <SourceLogo source={ref.source} size={14} />
          {CHAT_SOURCE_LABELS[ref.source]}
          {pendingOnly ? '' : ' · '}
          {pendingOnly
            ? null
            : metadata?.meeting
              ? 'Meeting chat'
              : metadata?.kind === 'group'
                ? activeParent
                  ? 'Group DM'
                  : 'Group conversation'
                : metadata?.kind === 'direct'
                  ? 'Direct conversation'
                  : metadata?.kind === 'private' && ref.source === 'teams'
                    ? 'Private channel'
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
        {ref.source === 'teams' && metadata && <TeamsConversationControls conversation={metadata} />}
        {!pendingOnly && <ChatFavoriteButton target={{ kind: 'conversation', conversation: ref }} />}
      </div>
    </header>
  );
  return (
    <main
      className={`chat-page chat-conversation-page${activeParent ? ' chat-conversation-page--thread' : ''}`}
      data-source={ref.source}
      data-quote-active={!!replyQuote || undefined}
    >
      <PaneMediaPreview readerKey={JSON.stringify([ref, activeParent])}>
        {!activeParent && heading}
        {!activeParent && (!timeline || attention) && sourceNotice}
        {error && !pendingOnly && (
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
              <PaneMediaPreview readerKey={activeParent ? JSON.stringify(ref) : undefined}>
                {activeParent && heading}
                {activeParent && (!timeline || attention) && sourceNotice}
                <ChatHistoryList
                  key={`${navigationHistory?.visitId ?? ''}:${JSON.stringify(mainRequest)}`}
                  request={mainRequest}
                  selectedParentId={activeParent}
                  visitId={navigationHistory?.visitId}
                  autoFocus={(!activeParent || !narrow) && !needsChatReplyFocus(replyFocus, consumedReplyFocus)}
                  sends={sends}
                  renderSendState={sendState}
                />
                {sendError && <p role="alert">{sendError}</p>}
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
              </PaneMediaPreview>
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
        {pendingOnly && (
          <div className="chat-conversation-columns">
            <section className="chat-conversation-main" aria-label="Conversation messages">
              <div className="chat-history" data-testid="chat-history">
                {sends.map((send) => (
                  <PendingSendView key={`${send.source}:${send.partId}`} send={send} sendState={sendState(send)} />
                ))}
              </div>
              {sendError && <p role="alert">{sendError}</p>}
            </section>
          </div>
        )}
        {!metadata && !error && (
          <p role="status" className="chat-page-content">
            Loading conversation…
          </p>
        )}
      </PaneMediaPreview>
    </main>
  );
}

/**
 * The title of a conversation that Brief holds no catalog row for: the destination label held by the send's draft,
 * or, when the draft is gone, the recipient's identifier.
 */
function useSendDestination(send: ConversationSend | undefined, ref: SourceConversationRef): string | null {
  const [label, setLabel] = useState<{ draftId: string; label: string | null } | null>(null);
  const draftId = send?.draftId;
  useEffect(() => {
    if (!draftId) return;
    let current = true;
    void brief()
      .chatDraft(draftId)
      .then(
        (draft) => {
          const named = draft?.recipients.map((recipient) => recipient.label.trim()).filter(Boolean) ?? [];
          if (current) setLabel({ draftId, label: named.length ? named.join(', ') : null });
        },
        () => {
          if (current) setLabel({ draftId, label: null });
        },
      );
    return () => {
      current = false;
    };
  }, [draftId]);
  if (!draftId || label?.draftId !== draftId) return null;
  return label.label ?? recipientIdentifier(ref);
}

/** A readable recipient identifier: the phone number of a WhatsApp or Messages chat, else the native id. */
function recipientIdentifier(ref: SourceConversationRef): string {
  const id = ref.nativeConversationId;
  if (ref.source === 'whatsapp') {
    const user = /^(\d+)@s\.whatsapp\.net$/.exec(id)?.[1];
    return user ? `+${user}` : id;
  }
  // A Messages chat guid ends with its handle: "iMessage;-;+15550142290".
  if (ref.source === 'imessage') return id.split(';').at(-1) || id;
  return id;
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

/**
 * A Teams link opens the shared conversation reader (unify-teams-shared-surfaces D5). A link from before the change
 * names the Microsoft account key and the native message; main resolves it to the Teams source account and the message
 * record in one read, and the page replaces the address with the shared form. Nothing is written to Teams. The link is
 * resolved once per conversation. A later message or thread choice in the same conversation keeps the reader mounted, so
 * closing a thread returns focus to the reply summary that opened it, as for Slack.
 */
function TeamsConversationLink({
  link,
  parent,
  message,
  replyFocus,
}: {
  link: SourceConversationRef;
  parent: string | null;
  message: string | null;
  replyFocus?: string | undefined;
}): JSX.Element {
  const navigate = useNavigationNavigate('update');
  const { revision } = useChatState();
  const [resolved, setResolved] = useState<
    | { conversation: SourceConversationRef; messageId: string | null; accountKey: string; asked: string | null }
    | null
    | undefined
  >(undefined);
  useEffect(() => {
    let current = true;
    void brief()
      .chatTeamsLink({ accountId: link.accountId, nativeConversationId: link.nativeConversationId, message })
      .then(
        (answer) => {
          if (!current) return;
          setResolved(answer && { ...answer, asked: message });
          if (answer && (answer.conversation.accountId !== link.accountId || answer.messageId !== message))
            navigate(conversationHref(answer.conversation, answer.messageId ?? undefined, parent ?? undefined), {
              replace: true,
            });
        },
        () => {
          if (current) setResolved(null);
        },
      );
    return () => {
      current = false;
    };
  }, []);
  if (resolved === undefined)
    return (
      <main className="chat-page chat-conversation-page" data-source="teams">
        <p role="status" className="chat-page-content">
          Loading conversation…
        </p>
      </main>
    );
  if (resolved === null)
    return (
      <main className="chat-page chat-page-content">
        <h1>Conversation unavailable</h1>
        <p>The Microsoft Teams account or conversation is no longer in Brief.</p>
        <Link to="/chat">Back to Chat</Link>
      </main>
    );
  return (
    <TeamsChatProvider
      accountKey={resolved.accountKey}
      conversation={resolved.conversation.nativeConversationId}
      revision={revision}
    >
      <Conversation
        key={JSON.stringify(resolved.conversation)}
        conversation={resolved.conversation}
        parent={parent}
        message={message === resolved.asked ? resolved.messageId : message}
        replyFocus={replyFocus}
        replyQuote={null}
      />
    </TeamsChatProvider>
  );
}
