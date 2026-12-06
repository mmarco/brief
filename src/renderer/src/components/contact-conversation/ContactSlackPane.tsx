import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CHAT_WINDOW_SIZE, conversationHref } from '../../../../shared/web/chat';
import type { ContactSlackThread } from '../../../../shared/web/contactSlackThread';
import { brief } from '../../lib/brief';
import { mergeChatMessages } from '../../lib/useChatHistory';
import { useSourceDataChanged } from '../../lib/useSourceDataChanged';
import { purgeReaches, useSourceEvidencePurged } from '../../lib/sourceEvidencePurge';
import { useMessageReactionsChanged } from '../../lib/useMessageReaction';
import { ChatMessageView } from '../chat/ChatMessageView';
import { SlackThreadPane } from '../chat/SlackThreadPane';
import { DrilldownLink } from '../NavigationLink';
import { Button, IconButton } from '../ui/button';
import { Icon } from '../ui/Icon';

export function ContactSlackPane({
  contactId,
  recordId,
  expectedGeneration,
  onClose,
  onGeneration,
}: {
  contactId: string;
  recordId: string;
  expectedGeneration?: number | undefined;
  onClose: () => void;
  onGeneration?: ((generation: number) => void) | undefined;
}): JSX.Element {
  const [thread, setThread] = useState<ContactSlackThread | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const latest = useRef<ContactSlackThread | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const generationFence = useRef(expectedGeneration);
  generationFence.current = expectedGeneration;
  const reportGeneration = useRef(onGeneration);
  reportGeneration.current = onGeneration;
  const fallbackHeading = useRef<HTMLHeadingElement>(null);

  const read = useCallback(
    async (direction?: 'older' | 'newer', lane: 'foreground' | 'background' = 'foreground') => {
      const previous = latest.current;
      const generation = previous?.generation ?? generationFence.current;
      const cursor = direction === 'older' ? previous?.history.olderCursor : previous?.history.newerCursor;
      if (direction && !cursor) return;
      const ticket = ++sequence.current;
      setBusy(true);
      setError('');
      try {
        const next = await (lane === 'background' ? brief('background') : brief()).readContactSlackThread({
          contactId,
          recordId,
          limit: CHAT_WINDOW_SIZE,
          ...(generation !== undefined ? { generation } : {}),
          ...(direction && cursor ? { direction, cursor } : {}),
        });
        if (sequence.current !== ticket) return;
        if (!next) {
          latest.current = null;
          setThread(null);
          if (generation !== undefined) close.current();
          else setError('This thread is no longer available.');
          return;
        }
        if (previous && direction) {
          next.history = {
            ...next.history,
            messages: mergeChatMessages(previous.history.messages, next.history.messages),
            olderCursor: direction === 'older' ? next.history.olderCursor : previous.history.olderCursor,
            newerCursor: direction === 'newer' ? next.history.newerCursor : previous.history.newerCursor,
          };
        }
        latest.current = next;
        reportGeneration.current?.(next.generation);
        setThread(next);
      } catch {
        if (sequence.current === ticket) setError('Could not open this thread.');
      } finally {
        if (sequence.current === ticket) setBusy(false);
      }
    },
    [contactId, recordId],
  );
  useEffect(() => {
    void read();
    fallbackHeading.current?.focus({ preventScroll: true });
    return () => {
      sequence.current++;
    };
  }, [read]);
  const refresh = useCallback(() => void read(undefined, 'background'), [read]);
  useSourceDataChanged(refresh);
  useMessageReactionsChanged(recordId, refresh);
  useSourceEvidencePurged((change) => {
    if (purgeReaches(change, recordId, latest.current?.discussion.accountId)) close.current();
  });

  const focus = useRef<HTMLDivElement>(null);
  const anchored = useRef(false);
  useLayoutEffect(() => {
    if (thread && focus.current && !anchored.current) {
      anchored.current = true;
      focus.current.scrollIntoView?.({ block: 'nearest' });
    }
  }, [thread]);
  const retry = error ? (
    <p role="status">
      {error}{' '}
      <Button variant="secondary" size="compact" onClick={() => void read()}>
        Retry
      </Button>
    </p>
  ) : null;

  if (!thread) {
    return (
      <section
        className="contact-slack-thread"
        aria-label="Thread"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !event.defaultPrevented) {
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <header className="contact-slack-thread__pending">
          <h2 ref={fallbackHeading} tabIndex={-1}>
            Thread
          </h2>
          <IconButton variant="ghost" size="compact" label="Close thread" onClick={onClose}>
            <Icon name="close" />
          </IconButton>
        </header>
        {busy ? <p role="status">Loading thread…</p> : retry}
      </section>
    );
  }

  const { discussion, original, history } = thread;
  const { parentId, ...conversation } = discussion;
  return (
    <SlackThreadPane
      conversation={conversation}
      parentId={parentId}
      conversationLabel={history.conversation.label}
      onClose={onClose}
      history={
        <div className="contact-slack-thread__history">
          {retry}
          {original ? (
            <ChatMessageView
              message={original}
              inThread
              displaySender={original.direction === 'outgoing' ? 'You' : undefined}
              reactionAvailability="unchecked"
              onReactionsChanged={refresh}
            />
          ) : (
            <p className="contact-slack-thread__missing">
              The original message is unavailable in this Contact thread.{' '}
              <DrilldownLink to={conversationHref(discussion, recordId, discussion.parentId)}>
                Open in Slack conversation
              </DrilldownLink>
            </p>
          )}
          <div className="contact-slack-thread__count">
            {history.total} {history.total === 1 ? 'reply' : 'replies'}
          </div>
          {history.olderCursor ? (
            <Button variant="ghost" size="compact" disabled={busy} onClick={() => void read('older')}>
              Load older replies
            </Button>
          ) : null}
          {history.messages.map((message) => (
            <div key={message.id} ref={message.id === recordId ? focus : null}>
              <ChatMessageView
                message={message}
                inThread
                threadField
                displaySender={message.direction === 'outgoing' ? 'You' : undefined}
                reactionAvailability="unchecked"
                onReactionsChanged={refresh}
              />
            </div>
          ))}
          {history.newerCursor ? (
            <Button variant="ghost" size="compact" disabled={busy} onClick={() => void read('newer')}>
              Load newer replies
            </Button>
          ) : null}
        </div>
      }
    />
  );
}
