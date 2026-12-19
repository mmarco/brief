import { InlineAction } from '../ui/button';
import { useId, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { conversationHref, type ChatMessage } from '../../../../shared/web/chat';
import { useNavigationNavigate } from '../../lib/navigationHistoryContext';
import { SlackThreadSummary } from './SlackThreadSummary';

type ReplyCount = { held: number; reported: number | null; incomplete: boolean };

export function ChatDiscussionDisclosure({
  message,
  discussion,
  renderDiscussion,
}: {
  message: ChatMessage;
  discussion?: ReplyCount | undefined;
  renderDiscussion?: ((parentId: string) => ReactNode) | undefined;
}): JSX.Element | null {
  return (
    <Discussion
      key={JSON.stringify([message.conversation, message.id, message.parentId])}
      message={message}
      discussion={discussion}
      renderDiscussion={renderDiscussion}
    />
  );
}
function Discussion({
  message,
  discussion,
  renderDiscussion,
}: {
  message: ChatMessage;
  discussion?: ReplyCount | undefined;
  renderDiscussion?: ((parentId: string) => ReactNode) | undefined;
}): JSX.Element | null {
  const [expanded, setExpanded] = useState(false),
    trigger = useRef<HTMLButtonElement>(null),
    region = useId();
  const held =
    message.conversation.source === 'imessage'
      ? discussion?.held
      : message.conversation.source === 'slack'
        ? (message.slackThread?.held ?? message.replyCount)
        : message.replyCount;
  if (message.conversation.source === 'whatsapp' || !held || message.deleted || !renderDiscussion) return null;
  const parentId = message.parentId && message.parentId !== message.nativeId ? message.parentId : message.nativeId;
  // A Slack or Teams thread opens in the thread pane beside the conversation; its reply summary routes there.
  if (message.conversation.source === 'slack' || message.conversation.source === 'teams')
    return <SlackSummaryRoute message={message} parentId={parentId} count={held} />;
  return (
    <section className="reader-discussion">
      <InlineAction
        type="button"

        ref={trigger}
        aria-expanded={expanded}
        aria-controls={region}
        onClick={() => setExpanded(!expanded)}
      >
        {expanded ? 'Hide' : message.conversation.source === 'imessage' ? `${held} held` : held}{' '}
        {held === 1 ? 'reply' : 'replies'}
        {message.conversation.source === 'imessage' && discussion?.incomplete ? ' · Partial history ' : ' '}
        <span aria-hidden="true">{expanded ? '⌃' : '⌄'}</span>
      </InlineAction>
      {expanded && (
        <div
          id={region}
          role="region"
          aria-label="Held discussion"
          className="reader-discussion__body"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              setExpanded(false);
              trigger.current?.focus();
            }
          }}
        >
          {renderDiscussion(parentId)}
          <Link to={conversationHref(message.conversation, message.id, parentId)}>Open full discussion</Link>
        </div>
      )}
    </section>
  );
}

function SlackSummaryRoute({ message, parentId, count }: { message: ChatMessage; parentId: string; count: number }) {
  const navigate = useNavigationNavigate('update');
  return (
    <section className="reader-discussion">
      <SlackThreadSummary
        summary={message.slackThread}
        count={count}
        onOpen={() => navigate(conversationHref(message.conversation, message.id, parentId), { replace: true })}
      />
    </section>
  );
}
