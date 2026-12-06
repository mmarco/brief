/**
 * The Inbox list head (consolidate-inbox-filters): the open view's name in the Title role, then the source choice
 * and what the list holds in its own units, then the view's one action (Unread's Mark all read). Its heading is the
 * list's focus target after a sidebar visit. Unread's line first says, in words, that it lists only unread messages in
 * Inbox for its mode (Prioritized or Standard, which apply on Unread) and choice (REV-34): a held unread message outside
 * Inbox stays in its conversation, so the count is never "everything unread". Check Status and Refresh end the title line
 * (harmonize-inbox-view-controls D1): they describe the list, and the toolbar has no room for them.
 */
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

const MODE_LABELS = { prioritized: 'Prioritized', standard: 'Standard' } as const;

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
  mode,
  choiceLabel,
  conversations,
  messages,
  items,
  unknownSources = [],
  action,
}: {
  view: InboxView;
  /** The Inbox mode; named on Unread only, the one filtered view it applies to. */
  mode: keyof typeof MODE_LABELS;
  choiceLabel: string;
  conversations?: number | null | undefined;
  messages?: number | null | undefined;
  items?: { count: number | null; noun: string } | null | undefined;
  unknownSources?: readonly InboxSource[] | undefined;
  action?: ReactNode;
  /** Check Status and Refresh, at the end of the title line. */
}): JSX.Element | null {
  // Prioritized has no whole-mode distinct conversation count (a mixed conversation sits in both buckets), so its
  // Unread names Needs your attention's own total, labelled by that bucket (inbox-membership: Prioritized labels its
  // bucket counts separately).
  const prioritizedUnread = view === 'unread' && mode === 'prioritized';
  const parts = [
    ...(view === 'unread' ? ['Only unread messages in Inbox', MODE_LABELS[mode]] : []),
    choiceLabel,
    conversations == null
      ? null
      : prioritizedUnread
        ? counted(conversations, 'conversation needs attention', 'conversations need attention')
        : counted(conversations, 'conversation', 'conversations'),
    messages != null
      ? view === 'unread'
        ? counted(messages, 'unread message', 'unread messages')
        : counted(messages, 'message', 'messages')
      : null,
    items && items.count !== null ? `${items.count.toLocaleString()} ${items.noun}` : null,
  ].filter((part): part is string => part !== null);
  if (view === 'all' && !action && !unknownSources.length) return null;
  return (
    <div className="brief-inbox__list-summary" data-testid="inbox-list-summary">
      {view !== 'all' ? <p className="brief-inbox__list-scope">{parts.join(' · ')}</p> : null}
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
