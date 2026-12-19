import { useContext } from 'react';
import { InboxReplyLayout } from './InboxReplyLayout';
/**
 * The reply box at the bottom of the shared live reader (Inbox and Ask's live reader)
 * (improve-inbox-reply-composers D4, inbox-conversations "The conversation reader ends with a reply box").
 *
 * Chat sources:
 *
 *   • It mounts the conversation's existing `ConversationComposer` (`embedded`, as a Contact's reply box does), so
 *     draft identity, saving, conflicts, the leave guard and Send stay in `ChatComposer`. A mounted, untouched composer
 *     saves nothing, so opening and focusing the box create no draft.
 *   • Slack: the box writes to the conversation's draft, or to a thread's draft when the target is a thread ("Replying
 *     in thread", with an icon button back to the conversation). A row whose target is a thread reply starts on that
 *     thread (`threadParent`). Each target keeps its own draft; switching saves the pending text first.
 *   • WhatsApp: Reply adds the exact message's removable quote to the conversation's draft and keeps its text.
 *   • iMessage: the conversation's draft; Reply in Messages keeps its native handoff and never reaches the box.
 *   • Microsoft Teams: the Teams conversation composer, inside the reader's TeamsConversationScope. It writes to the
 *     chat's draft, the channel's new post or a channel thread's reply ("Replying in thread", as for Slack). It sends
 *     only through the Teams action owner.
 *   • A conversation that cannot send (source disconnected, session or link lost, account being removed) shows why
 *     and the step that fixes it, as a Contact's reply box does, and draws no Send. Its draft still saves.
 *   • A conversation that becomes unavailable saves the pending text before the box goes.
 *   • `onFirstEdit` runs once, at the first typing, paste or control use in the box (the reader stops pinning then).
 *
 * Email threads (Gmail, Outlook, Apple Mail) get `MailReplyBox`.
 */
import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { SourceConversation, SourceConversationRef } from '../../../../shared/web/chat';
import type { SourceKind } from '../../../../shared/web/sourceDescriptors';
import type { WhatsappQuoteRef } from '../../../../shared/web/whatsappSend';
import { ConversationComposer } from '../chat/ConversationComposer';
import { CHAT_SOURCE_LABELS, chatSettingsHref } from '../chat/ChatSourceSelector';
import { StepNotice, replyStepOf, type ReplyStep } from '../contact-reply/ContactReplyBox';
import { composerControlSet } from '../compose/ComposerControls';
import { IconButton } from '../ui/button';
import { Icon } from '../ui/Icon';
import type { MailProvider } from '../../../../shared/web/emailCompose';
import type { ReaderThread } from './conversationReaderPort';
import { MailReplyBox } from './MailReplyBox';
import type { ReaderReply } from './readerReplyContext';
import { ReaderReplyTray, type ReaderReplyTrayHandle } from './ReaderReplyTray';
import { EMPTY_COMPOSER_PRESENTATION } from '../../lib/composerPresentation';

const CHAT_BOX_SOURCES = new Set<SourceKind>(['slack', 'whatsapp', 'imessage', 'teams']);
const MAIL_BOX_SOURCES = new Set<SourceKind>(['gmail', 'outlook-mail', 'apple-mail']);

interface BoxTarget {
  parent: string | null;
  quote: WhatsappQuoteRef | null;
  /** A new value asks the composer for focus (and, on WhatsApp, applies `quote`). */
  request: string | undefined;
}

/**
 * Why this conversation cannot send now, with the step that fixes it (contact-reply: a channel that cannot send yet);
 * null when it can. The draft stays editable and saves; Send is not drawn.
 */
function sendStep(conversation: SourceConversation): ReplyStep | null {
  const coverage = conversation.coverage;
  if (conversation.unavailable) return { text: 'The source no longer exposes this conversation.' };
  if (coverage?.phase === 'cleanup-pending') return { text: 'This account is being removed from Brief.' };
  if (conversation.source === 'slack' && coverage?.slack?.sessionLost) return replyStepOf('slack-session-lost');
  if (!conversation.enabled)
    return {
      text: `${CHAT_SOURCE_LABELS[conversation.source]} is disconnected. Your draft stays in Brief.`,
      link: 'Reconnect in Settings',
      href: chatSettingsHref(conversation.source),
    };
  return null;
}

let requests = 0;
const nextRequest = (): string => `reader-reply:${++requests}`;

type ReaderReplyBoxProps = {
  /** The open conversation as its history read it; null while unknown or when it is gone. */
  conversation: SourceConversation | null;
  source: SourceKind;
  /** False for a frozen copy: no box. */
  live: boolean;
  onFirstEdit?: (() => void) | undefined;
  /** Slack: the canonical parent of the thread the opened target replies in. */
  threadParent?: string | null | undefined;
  /** Where the box registers its ReaderReply for the reader's context (useReaderReplyHost). */
  handleRef?: MutableRefObject<ReaderReply | null> | undefined;
  /** Email: the thread's held rows as the history read them; null while unknown. */
  thread?: ReaderThread | null | undefined;
};

export function ReaderReplyBox(props: ReaderReplyBoxProps): JSX.Element | null {
  if (MAIL_BOX_SOURCES.has(props.source))
    return props.live && props.thread ? (
      <MailReplyBox
        source={props.source as MailProvider}
        thread={props.thread}
        onFirstEdit={props.onFirstEdit}
        handleRef={props.handleRef}
      />
    ) : null;
  return <ChatReplyBox {...props} />;
}

function ChatReplyBox({
  conversation,
  source,
  live,
  onFirstEdit,
  threadParent = null,
  handleRef,
}: ReaderReplyBoxProps): JSX.Element | null {
  const slack = source === 'slack',
    // Slack and Teams reply in a thread of the conversation; WhatsApp and iMessage write to the conversation only.
    threaded = slack || source === 'teams',
    available =
      live &&
      !!conversation &&
      !conversation.unavailable &&
      conversation.source === source &&
      CHAT_BOX_SOURCES.has(source),
    [shown, setShown] = useState(available),
    [target, setTarget] = useState<BoxTarget>(() => ({
      parent: threaded ? threadParent : null,
      quote: null,
      request: undefined,
    })),
    [notice, setNotice] = useState(''),
    flushRef = useRef<(() => Promise<boolean>) | null>(null),
    root = useRef<HTMLElement>(null),
    edited = useRef(false),
    switching = useRef(0),
    firstEdit = useRef(onFirstEdit),
    targetRef = useRef(target);
  const inline = useContext(InboxReplyLayout);
  const tray = useRef<ReaderReplyTrayHandle>(null);
  const [presentation, setPresentation] = useState(EMPTY_COMPOSER_PRESENTATION);
  firstEdit.current = onFirstEdit;
  targetRef.current = target;
  useEffect(() => {
    if (available) {
      setShown(true);
      return;
    }
    let current = true;
    // A conversation that stops being available unmounts the composer, which drops a pending save: save it first.
    // A failed save keeps the box, so the text and the composer's own error stay.
    void (flushRef.current?.() ?? Promise.resolve(true)).then((saved) => {
      if (current && saved) setShown(false);
    });
    return () => {
      current = false;
    };
  }, [available]);
  const switchTarget = (
    parent: string | null,
    quote: WhatsappQuoteRef | null,
    after?: () => void,
    focus = true,
  ): void => {
    const ticket = ++switching.current;
    const commit = () => {
      setNotice('');
      setTarget({ parent, quote, request: focus ? nextRequest() : undefined });
      after?.();
    };
    if (parent === targetRef.current.parent) {
      commit();
      return;
    }
    void (flushRef.current?.() ?? Promise.resolve(true)).then((saved) => {
      if (ticket !== switching.current) return;
      if (saved) commit();
      else setNotice('Could not save this draft. It stays here until it is saved.');
    });
  };
  useEffect(() => {
    if (!inline || !slack || !shown) return;
    inline.switchComposer.current = (parent, after, focus) => switchTarget(parent, null, after, focus);
    return () => {
      inline.switchComposer.current = null;
    };
  });
  useEffect(
    () => () => {
      switching.current++;
    },
    [],
  );
  const setChatTarget: ReaderReply['setChatTarget'] = ({ parentId, quote = null, recordId }) => {
    if (inline?.openThread.current && slack && parentId && recordId) {
      inline.openThread.current(parentId, recordId, true);
      return;
    }
    switchTarget(threaded ? parentId : null, threaded ? null : quote);
  };
  const retarget = useRef(setChatTarget);
  retarget.current = setChatTarget;
  const focusComposer = () => {
    const field = root.current?.querySelector<HTMLTextAreaElement>('textarea');
    if (field) field.focus({ preventScroll: true });
    else setTarget((old) => ({ ...old, request: nextRequest() }));
  };
  useEffect(() => {
    if (!handleRef || !shown) return;
    const handle: ReaderReply = {
      setChatTarget: (t) => tray.current?.reveal(() => retarget.current(t)),
      // Mail targets reach the mail box (MailReplyBox), never a chat box.
      setMailTarget: () => {},
      focus: () => tray.current?.reveal(focusComposer),
    };
    handleRef.current = handle;
    return () => {
      if (handleRef.current === handle) handleRef.current = null;
    };
  }, [handleRef, shown]);
  if (!shown || !conversation) return null;
  const step = sendStep(conversation);
  const ref: SourceConversationRef = {
    source: conversation.source,
    accountId: conversation.accountId,
    nativeConversationId: conversation.nativeConversationId,
  };
  const edit = () => {
    if (edited.current) return;
    edited.current = true;
    firstEdit.current?.();
  };
  const offerFiles = composerControlSet(conversation.source, {
    group: conversation.nativeConversationId.endsWith('@g.us'),
  }).actions.includes('attach');
  return (
    <ReaderReplyTray
      ref={tray}
      inlineChat={!!inline}
      onOpenFocus={focusComposer}
      label={`Reply to ${conversation.label}…`}
      person={conversation.kind === 'direct'}
      presentation={{ ...presentation, blockingError: notice || presentation.blockingError }}
      canSend={!step}
      notice={
        step ? (
          source === 'imessage' ? (
            <details className="inbox-message-reply-status">
              <summary title={step.text.split('.')[0]}>
                <Icon name="info" size={16} />
                <span>{step.text.split('.')[0]}</span>
              </summary>
              <StepNotice step={step} />
            </details>
          ) : (
            <StepNotice step={step} />
          )
        ) : null
      }
    >
      <section
        ref={root}
        className="reader-reply"
        aria-label="Reply box"
        onInputCapture={edit}
        onPasteCapture={edit}
        onClickCapture={(event) => {
          if (event.target instanceof Element && event.target.closest('button')) edit();
        }}
      >
        {notice && (
          <p className="reader-reply__notice" role="alert">
            {notice}
          </p>
        )}
        {threaded && target.parent && !(inline && slack) && (
          <p className="reader-reply__thread">
            <span>Replying in thread</span>
            <IconButton
              variant="ghost"
              size="compact"

              label="Reply to the conversation"
              title="Reply to the conversation"
              onClick={() => setChatTarget({ parentId: null })}
            >
              <Icon name="close" size={18} />
            </IconButton>
          </p>
        )}
        <div className="reader-reply__frame">
          <ConversationComposer
            key={`${JSON.stringify(ref)}\nparent:${target.parent ?? ''}`}
            conversation={ref}
            parent={target.parent}
            focusRequest={target.request}
            replyQuote={target.quote}
            imessageService={conversation.imessageService ?? null}
            conversationLabel={{ conversation: ref, label: conversation.label }}
            offerSend={!step}
            offerFiles={offerFiles}
            flushRef={flushRef}
            onPresentationChange={setPresentation}
            embedded
          />
        </div>
      </section>
    </ReaderReplyTray>
  );
}
