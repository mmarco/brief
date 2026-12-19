import type { TextCarryRef } from '../../lib/textCarry';
import { brief } from '../../lib/brief.js';
import { useEffect, useState, type ReactNode } from 'react';
import type { ChatDraft, ChatDraftTarget, SourceConversationRef } from '../../../../shared/web/chat';
import type { WhatsappQuoteRef } from '../../../../shared/web/whatsappSend';
import { ChatComposer, TeamsDraftComposer } from './ChatComposer';
import { useTeamsChat, useTeamsChatStatus } from './teamsChat';
import { Button } from '../ui/button';
import type { ComposerPresentation } from '../../lib/composerPresentation';

/**
 * Opens a conversation's (or a discussion's) local draft and mounts the Chat composer on it. A Teams conversation's
 * draft is held by the Teams draft owner in chat_drafts, one per destination: the chat, the channel post, or the reply
 * to one root. It sends only through the Teams action owner (teamsAction, teams_attempts) with the frozen draft.
 */
export function ConversationComposer(props: Parameters<typeof SharedConversationComposer>[0]): JSX.Element {
  return props.conversation.source === 'teams' ? (
    <TeamsConversationComposer
      conversation={props.conversation}
      parent={props.parent}
      focusRequest={props.focusRequest}
    />
  ) : (
    <SharedConversationComposer {...props} />
  );
}

function TeamsConversationComposer({
  conversation,
  parent,
  focusRequest,
}: {
  conversation: SourceConversationRef;
  parent: string | null;
  /** A message's Reply asks for focus, as on the shared composer. The Teams composer consumes it. */
  focusRequest?: string | undefined;
}): JSX.Element {
  const chat = useTeamsChat();
  const status = useTeamsChatStatus();
  if (!chat?.view) {
    // As the shared composer's draft read: a failed read says so and offers Retry, never an endless "Opening…".
    if (status?.state === 'failed')
      return (
        <div role="alert">
          <p>The local draft could not be opened.</p>
          <Button size="compact" variant="ghost" onClick={status.retry}>
            Retry
          </Button>
        </div>
      );
    if (status?.state === 'unavailable') return <p role="status">Draft unavailable.</p>;
    return <p role="status">Opening local draft…</p>;
  }
  const destination = chat.conversation;
  const label = parent
    ? 'Reply in thread'
    : destination?.kind === 'channel'
      ? 'New channel post'
      : 'Message ' + (destination?.name ?? 'this conversation');
  return (
    <TeamsDraftComposer
      key={JSON.stringify([chat.accountKey, conversation.nativeConversationId, parent])}
      target={{ account: chat.accountKey, conversation: conversation.nativeConversationId, root: parent }}
      label={label}
      focusRequest={focusRequest}
      {...(destination && chat.view.permissions?.send ? { destination } : {})}
      {...(chat.view.permissions ? { permissions: chat.view.permissions } : {})}
    />
  );
}

function SharedConversationComposer({
  conversation,
  parent,
  focusRequest,
  replyQuote,
  imessageService,
  conversationLabel,
  offerSend,
  offerFiles,
  leading,
  flushRef,
  embedded,
  contactCompact,
  timeline,
  carryRef,
  carry,
  onPresentationChange,
  onDraftStarted,
}: {
  conversation: SourceConversationRef;
  parent: string | null;
  focusRequest?: string | undefined;
  replyQuote: WhatsappQuoteRef | null;
  imessageService: 'imessage' | 'sms' | null;
  conversationLabel?: { conversation: SourceConversationRef; label: string } | null | undefined;
  /** Passed to ChatComposer as is (a Contact's reply box; the Chat page leaves them unset). */
  offerSend?: boolean | undefined;
  offerFiles?: boolean | undefined;
  leading?: ReactNode | undefined;
  flushRef?: { current: (() => Promise<boolean>) | null } | undefined;
  /** ChatComposer's `embedded` (a Contact's reply box). */
  embedded?: boolean | undefined;
  /** Contact detail alone can show an idle chat draft in a compact frame. */
  contactCompact?: boolean | undefined;
  timeline?: boolean | undefined;
  /** ChatComposer's carry handle and carried text (a Contact's reply box, D6a). */
  carryRef?: TextCarryRef | undefined;
  carry?: string | undefined;
  onPresentationChange?: ((value: ComposerPresentation) => void) | undefined;
  onDraftStarted?: (() => void) | undefined;
}): JSX.Element {
  const [initial, setInitial] = useState<ChatDraft | null>(null),
    [ready, setReady] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    void brief()
      .chatDraftForConversation(conversation, parent)
      .then((draft) => {
        if (current) {
          setInitial(draft);
          setReady(true);
        }
      })
      .catch(() => {
        if (current) setError('The local draft could not be opened.');
      });
    return () => {
      current = false;
    };
  }, []);
  const target: ChatDraftTarget = { ...conversation, parentId: parent, recipients: initial?.recipients ?? [] };
  useEffect(() => {
    if (error) onPresentationChange?.({ hasDraft: false, statusText: null, blockingError: error });
  }, [error, onPresentationChange]);
  return error ? (
    <>
      <p role="alert">{error}</p>
      {leading}
    </>
  ) : ready ? (
    <ChatComposer
      initial={initial}
      target={target}
      reply={!!parent}
      focusRequest={focusRequest}
      replyQuote={
        replyQuote?.accountId === conversation.accountId && replyQuote.chatJid === conversation.nativeConversationId
          ? replyQuote
          : null
      }
      imessageService={imessageService}
      conversationLabel={conversationLabel}
      offerSend={offerSend}
      offerFiles={offerFiles}
      leading={leading}
      flushRef={flushRef}
      embedded={embedded}
      contactCompact={contactCompact}
      timeline={timeline}
      carryRef={carryRef}
      carry={carry}
      onPresentationChange={onPresentationChange}
      onDraftStarted={onDraftStarted}
    />
  ) : (
    <>
      <p role="status">Opening local draft…</p>
      {leading}
    </>
  );
}
