/**
 * The Inbox views as the View selector and the sidebar name them (compact-inbox-density-and-controls D2; inbox-filters
 * "Inbox views open from the toolbar"). Both read this one list, so there is one count map and one carry rule. Unread
 * and Starred are filters of All in the Filters row (move-unread-starred-to-filters), so All names them here.
 */
import {
  INBOX_VIEW_PATHS,
  inboxFilterParams,
  withInboxFilterParams,
  type InboxView,
} from '../../../shared/web/inboxConversations';
import type { InboxCountKey } from './useInboxFilterCounts';

/** The accessible unit of a count, one and many: "Threads, 2 with new replies", "Drafts & Sent, 1 draft". */
export type InboxViewUnit = readonly [one: string, many: string];

export interface InboxViewOption {
  view: InboxView;
  label: string;
  /** The count this view shows; All shows none. */
  key: InboxCountKey | null;
  unit: InboxViewUnit;
  /** Another view that this option also names (Drafts & Sent opens either list). */
  also?: InboxView;
}

export const INBOX_COMPOSE_PATH = '/inbox/compose';

export const INBOX_UNREAD_UNIT: InboxViewUnit = ['unread', 'unread'];

export const INBOX_VIEW_OPTIONS: readonly InboxViewOption[] = [
  { view: 'all', label: 'All', key: null, unit: ['conversation', 'conversations'] },
  { view: 'threads', label: 'Threads', key: 'threadsWithNewReplies', unit: ['with new replies', 'with new replies'] },
  { view: 'drafts', label: 'Drafts & Sent', key: 'drafts', unit: ['draft', 'drafts'], also: 'sent' },
];

/** A view visit starts the list on page 1 (`useListVisit`) and moves focus to the list, not to the control. */
export const INBOX_LIST_VISIT = { listVisit: true, focusList: true } as const;

export function inboxViewOfPath(pathname: string): InboxView | null {
  const found = (Object.entries(INBOX_VIEW_PATHS) as Array<[InboxView, string]>).find(([, path]) => path === pathname);
  return found ? found[0] : null;
}

const carriesFilters = (view: InboxView | null): boolean => view === 'all' || view === 'unread';

/** The address of `target`, with the People and Attachments filters carried only between All and Unread. */
export function inboxViewPath(target: InboxView, from: InboxView | null, search: string): string {
  if (!carriesFilters(target)) return INBOX_VIEW_PATHS[target];
  const filters = carriesFilters(from) ? inboxFilterParams(new URLSearchParams(search)) : {};
  return withInboxFilterParams(INBOX_VIEW_PATHS[target], filters);
}
