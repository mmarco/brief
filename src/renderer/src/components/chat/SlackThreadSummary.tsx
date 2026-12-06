import type { SlackThreadSummary as Summary } from '../../../../shared/web/chat';
import { Avatar } from '../Avatar';
import { InlineAction } from '../ui/button';
import { Icon } from '../ui/Icon';
import './SlackThreadSummary.css';

export function SlackThreadSummary({
  summary,
  count,
  incomplete = false,
  className,
  onOpen,
}: {
  summary?: Summary | null | undefined;
  count: number;
  incomplete?: boolean;
  className?: string;
  onOpen(trigger: HTMLButtonElement): void;
}): JSX.Element {
  const people = [...new Set(summary?.people ?? [])].slice(0, 3),
    held = count,
    lastReplyAt = summary?.lastReplyAt ?? null,
    recency =
      lastReplyAt === null
        ? null
        : new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(lastReplyAt);
  return (
    <InlineAction
      className={`chat-message__thread-summary${className ? ` ${className}` : ''}`}
      data-testid="chat-thread-summary"
      aria-label={`Open Thread · ${held} ${held === 1 ? 'reply' : 'replies'}${people.length ? ` · ${people.join(', ')}` : ''}${recency ? ` · Last reply ${recency}` : ''}${incomplete ? ' · Partial history' : ''}`}
      onClick={(event) => onOpen(event.currentTarget)}
    >
      {people.length > 0 && (
        <span className="chat-message__thread-people" aria-hidden="true">
          {people.map((name) => (
            <Avatar key={name} name={name} uri={null} size="xs" />
          ))}
        </span>
      )}
      <span className="chat-message__thread-count">
        {held} {held === 1 ? 'reply' : 'replies'}
      </span>
      <span className="chat-message__thread-recency">
        {incomplete && <span>Partial history</span>}
        {lastReplyAt !== null && (
          <time
            dateTime={new Date(lastReplyAt).toISOString()}
            title={`Last reply ${new Date(lastReplyAt).toLocaleString()}`}
          >
            Last reply at {recency}
          </time>
        )}
      </span>
      <Icon name="chevron_right" size={16} />
    </InlineAction>
  );
}
