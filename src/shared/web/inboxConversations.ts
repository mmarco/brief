import type { AttentionBucket, InboxMode } from './attention';
import type { InboxConversationRef, StarOrigin } from './inboxConversationRef';
export type { InboxConversationRef, StarOrigin } from './inboxConversationRef';
import { INBOX_FEED_SOURCES, type InboxSource, type InspectionItem } from './sourceInspection';
import { SOURCE_DESCRIPTORS } from './sourceDescriptors';
import type { ChatReadJob } from './chat';
import type { InboxDateBounds } from './inboxDateRange';

/** Conversations per Inbox page and messages per Inbox reader window (speed-inbox-and-unread). The read's bound stays 50. */
export const INBOX_PAGE_SIZE = 25;

/** A native key is meaningful only in its exact source/account. Missing keys never merge. */
export interface InboxConversationScope {
  source?: InboxSource;
  accountId?: string;
  /** Email only or Messaging only; exclusive with `source`. */
  group?: InboxGroup;
  /** The Inbox view; absent, `all` and `unread` keep Inbox membership. */
  view?: InboxView;
  mode?: InboxMode;
  bucket?: AttentionBucket;
  /** Fetch the highest-ranked waiting priority on entry, or page one named group. */
  priorityWindow?: 'first' | { groupId: string };
  /** Only conversations with an unread qualifying message: on All (the Unread view) and on Starred. */
  unread?: boolean;
  /** The list's order on All and Unread (absent: Newest first); part of the cursor's scope (D4). */
  sort?: InboxSort;
  /**
   * The People filter on All and Unread (D5): only the conversations in which this Contact takes part, whole. Part of
   * the cursor's scope.
   */
  contactId?: string;
  /**
   * The People filter's Favorites choice on All and Unread (compact-inbox-density-and-controls D5): only the
   * conversations in which at least 1 current Favorite takes part, whole. Never together with `contactId`. Part of the
   * cursor's scope.
   */
  favorites?: true;
  /**
   * The Attachments filter on All and Unread (D6): only the conversations with a held message that has a reported
   * attachment, whole. Part of the cursor's scope.
   */
  attachments?: true;
  /** Local calendar bounds for list reads, inclusive at the start and exclusive at the end. */
  dateBounds?: InboxDateBounds;
}
export interface InboxConversationRequest extends InboxConversationScope {
  countsOnly?: true;
  limit: number;
  cursor?: string;
}
export interface InboxConversationRow {
  /** Current source version for retaining authorized waiting-row summaries across list refreshes. */
  summaryVersion?: string | null;
  targetAttention?: import('./attention').RecordAttention;
  key: string;
  conversation: InboxConversationRef;
  representative: InspectionItem;
  targetId: string;
  /** Whether the target is unread, by the rule `unreadCount` counts with (an older message may be unread while it is not). */
  targetUnread: boolean;
  /** Timestamp of the actual read target when the preview differs. */
  targetTimestamp?: number | null;
  messageCount: number;
  unreadCount: number;
  /** The conversation's stars, source and Brief (`[]` when none), in every view (consolidate-inbox-filters). */
  stars: StarOrigin[];
  /**
   * The conversation star control's state (unify-inbox-stars D1): the conversation has a star of any origin (a source
   * star that no Brief choice hides, an exact-message star or its own Brief star).
   */
  starred: boolean;
  /** Source origins that a Brief-local "not starred" choice hides (the control's "Still …" status); absent when none. */
  hiddenStars?: StarOrigin[];
  /**
   * The row's Needs your attention group (add-inbox-priorities D7): an active priority (`today` when it has a Today
   * mark), or the Always group for a waiting conversation that matches no active priority. Null on every row of a list
   * that is not grouped: the other sections, Standard, and Needs your attention while groups are not in use.
   */
  priorityGroup: InboxPriorityGroup | null;
}
export type InboxPriorityGroup = { id: string; text: string; today: boolean } | { id: 'always' };
/**
 * The scope of the done reads (add-inbox-priorities D8): the source, account and All/Unread selection of the Needs your
 * attention list, as that list takes them.
 */
export type InboxPriorityDoneScope = Pick<InboxConversationScope, 'source' | 'accountId' | 'group' | 'unread'>;
/** The done conversations of one group (`groupId`: a priority id or `'always'`), paged like the conversation list. */
export interface InboxPriorityDoneRequest extends InboxPriorityDoneScope {
  groupId: string;
  limit: number;
  cursor?: string;
}
/** One group's "N done": a priority id or `'always'`, and its count (always above 0). */
export interface InboxPriorityDoneCount {
  groupId: string;
  count: number;
}
export interface InboxPrioritySummary {
  unreadCount: number;
  group: InboxPriorityGroup;
  rank: number;
  count: number;
}
export interface InboxConversationPage {
  /** Verified saved wording for this authorized waiting page and the current summary model. */
  cachedSummaries?: import('./types/priorities').PriorityRowSummary[];
  priorityGroups?: InboxPrioritySummary[];
  rows: InboxConversationRow[];
  nextCursor: string | null;
  generation: string;
  conversationCount: number;
  messageCount: number;
  nextChangeAt?: number | null;
}
export interface InboxTargetRequest {
  scope: InboxConversationScope;
  recordId: string;
  conversation?: InboxConversationRef;
  /** Context is explicitly selected within a still-eligible group, never a legacy direct link. */
  context?: boolean;
}
export interface InboxConversationTarget {
  scope: InboxConversationScope;
  conversation: InboxConversationRef;
  key: string;
  recordId: string;
  qualifying: boolean;
  /**
   * Prioritized only (recordAttention): the target's facts when it qualifies, else those of the newest message that
   * qualifies in the section. Null in Standard and Starred.
   */
  attention: import('./attention').RecordAttention | null;
  latestId: string;
  previousId: string | null;
  nextId: string | null;
  messageCount: number;
  /** The conversation's stars, as its rows carry them, whatever the view. */
  stars: StarOrigin[];
  /** The conversation star control's state, as its rows carry it (unify-inbox-stars D1). */
  starred: boolean;
  /** Source origins that a Brief-local "not starred" choice hides, as its rows carry them; absent when none. */
  hiddenStars?: StarOrigin[];
}
export interface InboxEmailHistoryRequest extends InboxTargetRequest {
  cursor?: string;
  direction?: 'older' | 'newer';
  limit: number;
  ids?: string[];
}
export interface InboxEmailHistory {
  rows: InspectionItem[];
  total: number;
  olderCursor: string | null;
  newerCursor: string | null;
}

export interface InboxChatHistoryRequest extends InboxTargetRequest {
  limit: number;
  cursor?: string;
  direction?: 'older' | 'newer';
  aroundId?: string;
  parentId?: string;
  ids?: string[];
}
export interface InboxReplyCount {
  held: number;
  reported: number | null;
  incomplete: boolean;
}
export interface InboxChatHistory {
  original?: import('./chat').ChatMessage | null;
  history: import('./chat').ChatHistory;
  discussion: { parentId: string; originalId: string | null } | null;
  anchorId: string | null;
  replies: Record<string, InboxReplyCount>;
}

/** Email only and Messaging only (consolidate-inbox-filters). */
export type InboxGroup = 'email' | 'messaging';
/** The one Inbox source choice every view, count and warm page is keyed by. */
export type InboxSourceChoice =
  | { kind: 'all' }
  | { kind: 'group'; group: InboxGroup }
  | { kind: 'source'; source: InboxSource; accountId: string | null };
export const INBOX_VIEWS = ['all', 'unread', 'threads', 'starred', 'drafts', 'sent'] as const;
export type InboxView = (typeof INBOX_VIEWS)[number];
/** Views with their own eligibility and one order: never Prioritized, never Unread. */
export const FILTERED_VIEWS: ReadonlySet<InboxView> = new Set<InboxView>(['threads', 'starred', 'drafts', 'sent']);
export const INBOX_ALL_CHOICE: InboxSourceChoice = { kind: 'all' };
/**
 * Derived from the source descriptors' chat flag, so a new Inbox source lands in exactly one group: a chat source is
 * Messaging, every other (mail) source is Email. It does not wait on the source's Search group.
 */
export const INBOX_GROUP_SOURCES: Readonly<Record<InboxGroup, readonly InboxSource[]>> = {
  email: INBOX_FEED_SOURCES.filter((s) => !SOURCE_DESCRIPTORS[s].chat),
  messaging: INBOX_FEED_SOURCES.filter((s) => SOURCE_DESCRIPTORS[s].chat),
};
export function inboxGroupOf(source: InboxSource): InboxGroup {
  return SOURCE_DESCRIPTORS[source].chat ? 'messaging' : 'email';
}
export function inboxChoiceSources(choice: InboxSourceChoice): readonly InboxSource[] {
  if (choice.kind === 'all') return INBOX_FEED_SOURCES;
  return choice.kind === 'group' ? INBOX_GROUP_SOURCES[choice.group] : [choice.source];
}
/** A stable string for cache and warm-page keys; each choice shape has its own prefix. */
export function inboxChoiceKey(choice: InboxSourceChoice): string {
  if (choice.kind === 'all') return 'all';
  return choice.kind === 'group' ? `group:${choice.group}` : `source:${choice.source}:${choice.accountId ?? '*'}`;
}
export function inboxChoiceScope(
  choice: InboxSourceChoice,
): Pick<InboxConversationScope, 'source' | 'accountId' | 'group'> {
  if (choice.kind === 'group') return { group: choice.group };
  if (choice.kind === 'source')
    return choice.accountId ? { source: choice.source, accountId: choice.accountId } : { source: choice.source };
  return {};
}
const isInboxSource = (value: string): value is InboxSource =>
  (INBOX_FEED_SOURCES as readonly string[]).includes(value);
/**
 * The choice a URL names, or null when it names none or an invalid one. `group` is the
 * selected conversation (InboxPage addresses), so Email/Messaging only is `only`.
 */
export function inboxChoiceFromParams(params: URLSearchParams): InboxSourceChoice | null {
  const only = params.get('only'),
    source = params.get('source'),
    account = params.get('account');
  if (only !== null)
    return source === null && account === null && (only === 'email' || only === 'messaging')
      ? { kind: 'group', group: only }
      : null;
  if (source === 'all') return account ? null : INBOX_ALL_CHOICE;
  if (source !== null) return isInboxSource(source) ? { kind: 'source', source, accountId: account || null } : null;
  return null;
}
export function inboxChoiceToParams(choice: InboxSourceChoice): Record<string, string> {
  if (choice.kind === 'group') return { only: choice.group };
  if (choice.kind === 'source')
    return { source: choice.source, ...(choice.accountId ? { account: choice.accountId } : {}) };
  return {};
}
export const INBOX_VIEW_PATHS: Readonly<Record<InboxView, string>> = {
  all: '/inbox',
  unread: '/inbox/unread',
  threads: '/inbox/threads',
  starred: '/inbox/starred',
  drafts: '/inbox/drafts',
  sent: '/inbox/sent',
};
/** How All and Unread order their conversations (harmonize-inbox-view-controls D4); Unread first is All's only. */
export const INBOX_SORTS = ['newest', 'oldest', 'unread'] as const;
export type InboxSort = (typeof INBOX_SORTS)[number];
/**
 * How many filters narrow the list (harmonize-inbox-view-controls): a source choice other than All sources, a People
 * choice (one Contact or Favorites) and Attachments each count once. The Filters button names this number.
 */
export function activeFilterCount(choice: InboxSourceChoice, filters: InboxFilters): number {
  return (
    (choice.kind === 'all' ? 0 : 1) + (filters.contactId || filters.favorites ? 1 : 0) + (filters.attachments ? 1 : 0)
  );
}
/**
 * The People and Attachments filters (harmonize-inbox-view-controls D5, D6; compact-inbox-density-and-controls D5): on
 * All and Unread only, kept in the Inbox address (`contact=<id>` or `people=favorites`, `attachments=1`), never in the
 * saved navigation state. `contactId` and `favorites` are exclusive.
 */
export interface InboxFilters {
  contactId?: string;
  favorites?: true;
  attachments?: true;
}
/** The longest Contact id an address may name; a longer one is not a filter. */
const MAX_CONTACT_PARAM = 1024;
/**
 * The filters an Inbox address names (D10): InboxPage and the sidebar read them the same way. An address that names a
 * Contact and Favorites (hand-edited, or an old link) reads as the Contact only, so the read never gets both.
 */
export function inboxFilterParams(params: URLSearchParams): InboxFilters {
  const contact = params.get('contact');
  const contactId = contact && contact.length <= MAX_CONTACT_PARAM ? contact : null;
  return {
    ...(contactId ? { contactId } : params.get('people') === 'favorites' ? { favorites: true as const } : {}),
    ...(params.get('attachments') === '1' ? { attachments: true as const } : {}),
  };
}
/** Replaces the filters in `params` with `filters`; other parameters stay. A Contact wins over Favorites. */
export function setInboxFilterParams(params: URLSearchParams, filters: InboxFilters): URLSearchParams {
  params.delete('contact');
  params.delete('people');
  params.delete('attachments');
  if (filters.contactId) params.set('contact', filters.contactId);
  else if (filters.favorites) params.set('people', 'favorites');
  if (filters.attachments) params.set('attachments', '1');
  return params;
}
/** An Inbox path (with or without a query) that carries `filters` instead of any it names (D10). */
export function withInboxFilterParams(path: string, filters: InboxFilters): string {
  const at = path.indexOf('?');
  const pathname = at < 0 ? path : path.slice(0, at);
  const query = setInboxFilterParams(new URLSearchParams(at < 0 ? '' : path.slice(at + 1)), filters).toString();
  return query ? `${pathname}?${query}` : pathname;
}
export interface InboxNavigationState {
  choice: InboxSourceChoice;
  /** The sidebar's Inbox filters disclosure. */
  filtersShown: boolean;
  /** The Inbox Filters row's disclosure (harmonize-inbox-view-controls D2). */
  filtersRowShown: boolean;
  explicitSort?: boolean;
  sort: InboxSort;
  notice?: 'unreadable';
}
export interface InboxChoicePageRequest {
  choice: InboxSourceChoice;
  cursor?: string;
  limit?: number;
}
/** Starred's list request (move-unread-starred-to-filters D2): `unread` keeps the conversations with an unread message. */
export interface InboxStarredPageRequest extends InboxChoicePageRequest {
  unread?: boolean;
  dateBounds?: InboxDateBounds;
}
export interface InboxFilterAccountCount {
  accountId: string;
  source: InboxSource;
  all: number;
  unread: number;
  threadsWithNewReplies: number;
  starred: number;
  drafts: number;
  sent: number;
}
export type InboxOutboxKind = 'local-draft' | 'email-draft' | 'mail-draft' | 'sent';
export interface InboxOutboxRow {
  /** Stable row id: `draft:<draftId>`, `email-draft:<draftId>`, or `record:<recordId>`. */
  id: string;
  kind: InboxOutboxKind;
  source: InboxSource;
  accountId: string;
  recordId: string | null;
  draftId: string | null;
  /** Recipient label for "To …", already resolved; never a sender-written name. */
  to: string;
  subject: string | null;
  excerpt: string;
  timestamp: number;
  /** Opens the reader for sent rows. */
  conversation: InboxConversationRef | null;
  /** A Teams draft whose send is pending (in flight or uncertain): the row shows "Send status unknown". */
  pending?: true;
}
/** A row of Drafts or Sent. Teams drafts and sent messages are ordinary rows (unify-teams-shared-surfaces 5.6). */
export type OutboxEntry = InboxOutboxRow;
export interface InboxOutboxPage {
  rows: OutboxEntry[];
  total: number;
  next: string | null;
}
/** A Starred row; `origins` names where each star came from. */
export interface InboxStarredRow extends InboxConversationRow {
  origins: StarOrigin[];
  /**
   * How many held messages of the conversation carry an exact-message star of any origin (a Brief star, Gmail's
   * STARRED label, a flag, a WhatsApp starred message); `inboxStarredMessages` lists them (complete-uat-ws03 D8).
   */
  starredMessageCount: number;
  /** One of the conversation's message stars is Not synced: line 3 adds "Not synced". */
  notSynced: boolean;
}
export interface InboxStarredPage extends Omit<InboxConversationPage, 'rows'> {
  rows: InboxStarredRow[];
  unknownSources: InboxSource[];
}
/**
 * One Inbox-local change (consolidate-inbox-filters, contract adaptation A2): the saved source choice, a
 * Brief star, or Mark all read's progress. One sequence and one subscription, as `ChatLocalChange`. `priorities`
 * (add-inbox-priorities D9) is a priorities write, or a matching batch that changed the matches (at most once in 5 s).
 */
export interface InboxLocalChange {
  sequence: number;
  kind:
    | 'inbox-navigation'
    | 'stars'
    | 'attention-conversation'
    | 'attention-done'
    | 'inbox-mark-all-read'
    | 'priorities'
    /** Assistant processing settings changed. Visible priority rows must request fresh summaries. */
    | 'priority-summary-route'
    /** The account mode or an account's kind changed (add-account-modes D6): every list reads again. */
    | 'account-mode';
  accountIds: string[];
  readJob?: ChatReadJob;
}
