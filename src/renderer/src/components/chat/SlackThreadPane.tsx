import { PaneMediaPreview, usePanePreview } from '../content-detail/PaneMediaPreview';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { SourceConversationRef } from '../../../../shared/web/chat';
import { brief } from '../../lib/brief';
import { useChatState } from '../../lib/chatState';
import { useConversationSends, type ConversationSend } from '../../lib/useConversationSends';
import { useSendActions, useSlackSendAgainDraft } from '../../lib/useSendActions';
import { IconButton } from '../ui/button';
import { Icon } from '../ui/Icon';
import { SourceLogo } from '../ui/SourceLogo';
import { ChatHistoryList } from './ChatHistoryList';
import { ConversationComposer } from './ConversationComposer';
import { SentMessageState } from './SentMessageState';
import { ThreadFollowButton } from './ThreadFollowButton';
import './SlackThreadPane.css';

export interface SlackThreadPaneProps {
  conversation: SourceConversationRef;
  /** The canonical native parent, resolved by the host before the pane opens. */
  parentId: string;
  /** A stored record ID anchors an exact reply in the bounded history window. */
  focusedRecordId?: string | null;
  conversationLabel?: string | null;
  onClose(): void;
  /** A scoped host can supply its own bounded reader without changing the pane or composer. */
  history?: ReactNode;
  composer?: ReactNode;
  visitId?: string | undefined;
  autoFocus?: boolean;
  inboxBack?: boolean;
  focusRequest?: string | undefined;
  /** The control that takes focus when the pane closes, when the host knows it and the pane does not (Back restored
   * the pane, so no opener had focus). Without it, focus returns to the element that had focus when the pane opened. */
  returnFocusTo?: (() => HTMLElement | null) | undefined;
}

export function SlackThreadPane({
  conversation,
  parentId,
  focusedRecordId,
  conversationLabel,
  onClose,
  history,
  composer,
  visitId,
  autoFocus = true,
  inboxBack = false,
  focusRequest,
  returnFocusTo,
}: SlackThreadPaneProps): JSX.Element {
  const parentPreview = usePanePreview();
  const ref: SourceConversationRef = {
    source: conversation.source,
    accountId: conversation.accountId,
    nativeConversationId: conversation.nativeConversationId,
  };
  const { revision } = useChatState(),
    [followed, setFollowed] = useState(false),
    followVersion = useRef(0),
    closeButton = useRef<HTMLButtonElement>(null),
    returnFocus = useRef<Element | null>(document.activeElement),
    closing = useRef(false),
    hostReturnFocus = useRef(returnFocusTo);
  hostReturnFocus.current = returnFocusTo;
  useEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
    // A host can close the pane after an asynchronous step (the Inbox composer saves before it leaves the thread),
    // and the opening control can only take focus once the pane is gone. So focus returns when the pane unmounts.
    // It moves only after the user's close, and only if focus has not gone elsewhere (a host or the user moved it).
    return () => {
      const previous = hostReturnFocus.current?.() ?? returnFocus.current,
        lost = !document.activeElement || document.activeElement === document.body;
      if (closing.current && lost && previous instanceof HTMLElement && previous.isConnected)
        previous.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    let current = true;
    const version = followVersion.current;
    void brief()
      .chatDiscussionState({ ...ref, parentId })
      .then((state) => {
        if (current && followVersion.current === version) setFollowed(state.followed);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [conversation.source, conversation.accountId, conversation.nativeConversationId, parentId, revision]);
  const close = (): void => {
    closing.current = true;
    onClose();
  };
  return (
    <aside
      className={`chat-thread-pane${history !== undefined ? ' chat-thread-pane--embedded' : ''}`}
      aria-label="Thread"
      // A host can drop a close (a failed draft save). Any later input in the pane ends that close; a new close sets
      // it again after this capture runs.
      onPointerDownCapture={() => {
        closing.current = false;
      }}
      onKeyDownCapture={() => {
        closing.current = false;
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        const target = event.target;
        if (
          target instanceof Element &&
          target.closest('textarea, input, [contenteditable="true"], [role="menu"], [role="dialog"]')
        )
          return;
        event.stopPropagation();
        close();
      }}
    >
      <PaneMediaPreview
        readerKey={
          parentPreview
            ? JSON.stringify([conversation.accountId, conversation.nativeConversationId, parentId])
            : undefined
        }
      >
        <header>
          <div className="chat-thread-pane__heading">
            {inboxBack && (
              <IconButton
                ref={closeButton}
                label={'Back to ' + (conversationLabel ?? 'channel')}
                size="compact"
                onClick={close}
              >
                <Icon name="arrow_back" size={17} />
              </IconButton>
            )}
            <h2>Thread</h2>
            <p>
              <SourceLogo source={ref.source} size={14} />
              {conversationLabel || 'Slack conversation'}
            </p>
          </div>
          <div className="chat-thread-pane__actions">
            <ThreadFollowButton
              discussion={{ ...ref, parentId }}
              followed={followed}
              onCommitted={(value) => {
                followVersion.current++;
                setFollowed(value);
              }}
            />
            {!inboxBack && (
              <IconButton ref={closeButton} label="Close thread" size="compact" onClick={close}>
                <Icon name="close" size={18} />
              </IconButton>
            )}
          </div>
        </header>
        {history === undefined ? (
          <ThreadHistory
            key={`${visitId ?? ''}:${parentId}:${focusedRecordId ?? ''}`}
            conversation={ref}
            parentId={parentId}
            focusedRecordId={focusedRecordId ?? null}
            visitId={visitId}
            autoFocus={autoFocus}
            revision={revision}
          />
        ) : (
          history
        )}
        {composer === undefined ? (
          <ConversationComposer
            key={`${ref.source}:${ref.accountId}:${ref.nativeConversationId}:${parentId}`}
            conversation={ref}
            parent={parentId}
            focusRequest={focusRequest}
            replyQuote={null}
            imessageService={null}
            conversationLabel={conversationLabel ? { conversation: ref, label: conversationLabel } : null}
            timeline
          />
        ) : (
          composer
        )}
      </PaneMediaPreview>
    </aside>
  );
}

/**
 * The thread's replies with the user's own sends to the thread. Each send shows its delivery state and recovery under
 * the reply, as the conversation does (messaging-polish D8). Slack Send again sends the thread's saved draft.
 */
function ThreadHistory({
  conversation,
  parentId,
  focusedRecordId,
  visitId,
  autoFocus,
  revision,
}: {
  conversation: SourceConversationRef;
  parentId: string;
  focusedRecordId: string | null;
  visitId: string | undefined;
  autoFocus: boolean;
  revision: number;
}): JSX.Element {
  const sends = useConversationSends({ ...conversation, parentId });
  const draft = useSlackSendAgainDraft(conversation, parentId, revision);
  const { error, actionsFor } = useSendActions(conversation.source, conversation.accountId, draft?.id ?? null);
  const sendState = (send: ConversationSend): JSX.Element => (
    <SentMessageState
      send={send}
      {...actionsFor(send)}
      {...(send.source === 'slack' && draft ? { draftVersion: draft.revision } : {})}
    />
  );
  return (
    <>
      <ChatHistoryList
        request={{ conversation, parentId, ...(focusedRecordId ? { aroundId: focusedRecordId } : {}) }}
        visitId={visitId}
        inThread
        autoFocus={autoFocus}
        sends={sends}
        renderSendState={sendState}
      />
      {error && <p role="alert">{error}</p>}
    </>
  );
}
