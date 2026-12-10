import type { ReactNode, Ref } from 'react';
import type { InboxView } from '../../../../shared/web/inboxConversations';
import type { InboxSource } from '../../../../shared/web/sourceInspection';
import { CONTENT_SOURCE_LABELS } from '../content/sourceLabels';

/** Unread and Starred are filters of All (move-unread-starred-to-filters): the title stays Inbox. */
const TITLES: Record<InboxView, string> = {
  all: 'Inbox',
  unread: 'Inbox',
  threads: 'Threads',
  starred: 'Inbox',
  drafts: 'Drafts & Sent',
  sent: 'Drafts & Sent',
};

const counted = (n: number, one: string, many: string): string => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export function InboxListTitle({
  view,
  headingRef,
}: {
  view: InboxView;
  headingRef: Ref<HTMLHeadingElement>;
}): JSX.Element {
  return (
    <header className="brief-inbox__list-title-line" data-testid="inbox-list-head">
      <div className="brief-inbox__list-title-inner" data-testid="inbox-list-title-line">
        <h1 ref={headingRef} tabIndex={-1}>
          {TITLES[view]}
        </h1>
      </div>
    </header>
  );
}

export function InboxListHead({
  view,
  unread,
  choiceLabel,
  conversations,
  messages,
  items,
  unknownSources = [],
  action,
}: {
  view: InboxView;
  mode: 'prioritized' | 'standard';
  unread?: boolean;
  choiceLabel: string;
  conversations?: number | null | undefined;
  messages?: number | null | undefined;
  items?: { count: number | null; noun: string } | null | undefined;
  unknownSources?: readonly InboxSource[] | undefined;
  action?: ReactNode;
}): JSX.Element | null {
  const compact = unread || view === 'all' || view === 'unread';
  const parts = [
    choiceLabel,
    conversations == null ? null : counted(conversations, 'conversation', 'conversations'),
    messages == null ? null : counted(messages, 'message', 'messages'),
    items && items.count !== null ? `${items.count.toLocaleString()} ${items.noun}` : null,
  ].filter((part): part is string => part !== null);
  if (compact && !action && !unknownSources.length) return null;
  return (
    <div className="brief-inbox__list-summary" data-testid="inbox-list-summary">
      {!compact ? <p className="brief-inbox__list-scope">{parts.join(' · ')}</p> : null}
      {action}
      {unknownSources.length ? (
        <p className="brief-inbox__list-scope" role="status">
          Stars not yet known for{' '}
          {new Intl.ListFormat('en-GB', { type: 'conjunction' }).format(
            unknownSources.map((source) => CONTENT_SOURCE_LABELS[source]),
          )}
          .
        </p>
      ) : null}
    </div>
  );
}
