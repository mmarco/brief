import { hasReadStatus } from '../../../shared/web/inboxDateRange';
import { contactVisit } from '../components/NavigationLink';
import { clearEarlierTeamsInboxLink, useEarlierTeamsInboxLink } from '../lib/earlierTeamsInboxLink';
import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { purgeRemovedInboxAccounts } from '../lib/useInboxWindow';
import { warmPages } from '../lib/warmPages';
import { useInboxConversationPages } from '../hooks/useInboxConversationPages';
import { useInboxPriorityWindows } from '../hooks/useInboxPriorityWindows';
import { useInboxListPages } from '../hooks/useInboxListPages';
import { useReaderStars } from '../hooks/useReaderStars';
import { useInboxContact } from '../hooks/useInboxContact';
import { usePriorityDone } from '../hooks/usePriorityDone';
import { brief } from '../lib/brief.js';
import {
  FILTERED_VIEWS,
  INBOX_ALL_CHOICE,
  INBOX_PAGE_SIZE,
  activeFilterCount,
  INBOX_VIEW_PATHS,
  inboxChoiceFromParams,
  inboxChoiceKey,
  inboxChoiceScope,
  inboxChoiceSources,
  inboxChoiceToParams,
  inboxFilterParams,
  inboxGroupOf,
  setInboxFilterParams,
  type InboxFilters,
  type InboxSourceChoice,
  type InboxView,
  type InboxConversationScope,
  type InboxConversationRef,
  type InboxConversationRow,
  type InboxConversationTarget,
  type InboxOutboxPage,
  type OutboxEntry,
  type InboxPriorityGroup,
  type InboxStarredPage,
  type InboxStarredRow,
} from '../../../shared/web/inboxConversations';
import { DEFAULT_INBOX_DATE_RANGE, inboxDateRangeLabel } from '../../../shared/web/inboxDateRange';
import { isChatSource, type ChatThread } from '../../../shared/web/chat';
import type { ContactDetail } from '../../../shared/web/types';
import { useChatState } from '../lib/chatState';
import { INBOX_SCHEMA } from '../../../shared/web/ipc/inboxSchema';
import { InboxConversationReader } from '../components/inbox/InboxConversationReader';
import { ConversationReaderFrame } from '../components/inbox/ConversationReaderFrame';
import { isMailActionSource } from '../components/content-detail/MailMessageActions';
import {
  ATTENTION_LABELS,
  type AttentionBucket,
  type AttentionLevel,
  type ContactAttention,
  type RecordAttention,
} from '../../../shared/web/attention';
import { Navigate, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { RootLink as Link } from '../components/NavigationLink.js';
import {
  useNavigationNavigate,
  useNavigationSearchParams,
  useOptionalNavigationHistory,
  useNavigationVisitStore,
} from '../lib/navigationHistoryContext.js';
import {
  INBOX_FEED_SOURCES,
  type InboxSource,
  type InspectionItem,
  type InspectionSource,
} from '../../../shared/web/sourceInspection';
import { sourceFailureText } from '../../../shared/web/sourceFailureCopy';
import { CONTENT_SOURCE_LABELS } from '../components/content/sourceLabels';
import { AskDraftComposer } from '../components/ask/AskDraftComposer';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { useInspectedList } from '../hooks/useInspectedList';
import { useInboxFeed } from '../hooks/useInboxFeed';
import { InboxPager } from '../components/inbox/InboxPager';
import { useListVisit } from '../lib/useCursorPages';
import { usePageFocus } from '../lib/usePageFocus';
import { useVisitRowAnchor } from '../lib/useVisitRowAnchor.js';
import '../styles/inbox.css';
import { formatDay } from '../lib/listDate.js';
import { SourceLogo } from '../components/ui/SourceLogo.js';
import { recordRowClass } from '../components/RecordRow';
import { InboxRow, senderTriggerName, type InboxSenderCardSlot } from '../components/inbox/InboxRow';
import { InboxSenderCard } from '../components/inbox/InboxSenderCard';
import { usePersonCards } from '../components/inbox/personCards';
import { TooltipProvider } from '../components/ui/tooltip';
import { useReadState, useToggleReadKey, type ChosenGroup } from '../lib/useReadState';
import { CheckStatus } from '../components/inbox/CheckStatus';
import { IconButton, Button } from '../components/ui/button';
import { Icon } from '../components/ui/Icon';
import { contentHref } from '../lib/openContent';
import { inboxAddressContentSource, useInboxChoice, useInboxUrlChoiceState } from '../lib/inboxChoice';
import { useInboxFilterCounts } from '../lib/useInboxFilterCounts';
import {
  InboxSourceMenu,
  VIEW_UNIT,
  inboxChoiceLabel,
  inboxChoiceShortLabel,
} from '../components/inbox/InboxSourceMenu';
import { InboxListHead, InboxListTitle } from '../components/inbox/InboxListHead';
import { InboxFiltersRow } from '../components/inbox/InboxFiltersRow';
import { InboxDateRangeFilter } from '../components/inbox/InboxDateRangeFilter';
import { inboxAddressRedirect } from './InboxRedirects';
import type { InboxPeoplePick } from '../components/inbox/InboxPeopleFilter';
import { InboxSortMenu, inboxListSort } from '../components/inbox/InboxSortMenu';
import { InboxViewMenu } from '../components/inbox/InboxViewMenu';
import { revealInboxSection } from '../components/inbox/revealInboxSection';
import { InboxBucketHeader } from '../components/inbox/InboxBucketHeader';
import { PriorityMatchingStatusLine } from '../components/priorities/PriorityMatchingStatusLine';
import { usePriorityMatchingStatus } from '../components/priorities/usePriorityMatchingStatus';
import { InboxPriorityDoneButton, InboxPriorityGroupHeader } from '../components/inbox/InboxPriorityGroupHeader';
import { showToast } from '../lib/openInSource';
import { InboxMarkAllRead } from '../components/inbox/InboxMarkAllRead';
import { InboxStar, STAR_ORIGIN_LABEL, type InboxStarProps } from '../components/inbox/InboxStar';
import { InboxStarredMessages } from '../components/inbox/InboxStarredMessages';
import { InboxThreadsView, chatScopeOfChoice } from '../components/inbox/InboxThreadsView';
import {
  InboxOutboxList,
  OUTBOX_PLACE,
  editDraftPath,
  editsDraftInBrief,
  mailDraftNotice,
  outboxItem,
} from '../components/inbox/InboxOutboxList';
import { ScopeTabs } from '../components/ui/scope-tabs';
import { LocalDraftEditor } from './chat/ChatComposePage';
import { InboxComposePane, MAX_COMPOSE_DRAFT_PARAM } from '../components/inbox/InboxComposePane';
import { useRepairSignIns } from '../components/settings/RepairSignIns';

/** The feed's sources that hold records, in the feed's order: "Gmail, Messages and WhatsApp". */
function feedSourceNames(accounts: readonly { source: InspectionSource }[]): string {
  const names = INBOX_FEED_SOURCES.filter((source) => accounts.some((value) => value.source === source)).map(
    (source) => CONTENT_SOURCE_LABELS[source],
  );
  return new Intl.ListFormat('en-GB', { style: 'long', type: 'conjunction' }).format(names);
}

/**
 * A group's read-on-choosing key in its list: Standard uses the group key, Prioritized's buckets their own, so a
 * group listed in both buckets is drawn and counted per bucket (the other bucket's row catches up on its next read).
 */
const readKey = (key: string, bucket?: AttentionBucket): string => (bucket ? `${bucket}:${key}` : key);

/** A listed group as useReadState chooses it: a chat with a native identity also marks its whole conversation. */
function chosenOf(group: InboxConversationRow, bucket?: AttentionBucket): ChosenGroup {
  const { source, accountId, identity } = group.conversation;
  return {
    key: readKey(group.key, bucket),
    account: { source, accountId },
    targetId: group.targetId,
    unreadCount: group.unreadCount,
    targetUnread: group.targetUnread,
    chat:
      isChatSource(source) && identity.kind === 'native'
        ? { source, accountId, nativeConversationId: identity.id }
        : null,
    conversation: group.conversation,
  };
}

/**
 * `/inbox` and `/inbox/:view` (consolidate-inbox-filters "Each Inbox view has its own address"): `inboxAddressRedirect`
 * resolves an unknown view, the old `unread=1` and a stray `unread` before the page body's hooks run, so a redirected
 * address never reads a list.
 * `/inbox/compose` (add-gmail-compose) is All's list with the Gmail composer in its reader pane: the same page as
 * `/inbox`, so the list keeps its state as the composer opens and closes.
 */
export function InboxPage(): JSX.Element {
  const { view: param } = useParams();
  const [params] = useSearchParams();
  if (param === 'compose') {
    const draft = params.get('draft');
    if (draft !== null && (draft.length === 0 || draft.length > MAX_COMPOSE_DRAFT_PARAM))
      return <Navigate replace to={INBOX_VIEW_PATHS.all} />;
    return <InboxViewPage key="all" pageView="all" composing />;
  }
  const redirect = inboxAddressRedirect(param, params);
  if (redirect) return <Navigate replace to={redirect} />;
  const pageView = (param ?? 'all') as InboxView;
  // Each view keeps its own list state; Back and Forward restore it through the position stores.
  return <InboxViewPage key={pageView} pageView={pageView} />;
}

/** A visit a closed composer returns to (add-gmail-compose): its page takes focus once it shows. */
const FOCUS_ON_RETURN = 'inbox:focus-on-return';

/** Why People and Attachments are unavailable while the Starred filter is on (move-unread-starred-to-filters D3). */
const STARRED_UNAVAILABLE = 'Not available with Starred';

/** The People filter's notice when its Contact is deleted or merged (inbox-filters "Contact deleted while chosen"). */
const CONTACT_GONE = 'The chosen Contact is no longer available. The People filter is cleared.';

/** An empty Unread, in either mode (REV-34, D8): no unread Inbox message here, which is not "nothing unread". */
function InboxMatchingStatus() {
  const status = usePriorityMatchingStatus();
  return <PriorityMatchingStatusLine status={status} />;
}

const UNREAD_EMPTY =
  'No unread messages in Inbox for this selection. Unread messages outside Inbox stay in their conversations.';

/**
 * The order value of a message with no held time (prioritized-attention-by-turn: the turn test's floor for a null
 * `timestamp`). Done on a row whose newest message has no time covers it with this value.
 */
const NO_TIME = -8_640_000_000_000_001;
const PRIORITIZED_BUCKETS: readonly AttentionBucket[] = ['attention', 'caught-up', 'muted'];
/**
 * The reader address's `bucket` for a done row of a priority group's done list (add-inbox-priorities 6.4). A done
 * conversation is in no Prioritized section (D6), so its reader resolves it in Standard Inbox, where it stays readable.
 */
const DONE_BUCKET = 'done';
/** A done row's id in the list (its `data-row-id` and read key): never the id of the same conversation's waiting row. */
const doneRowKey = (key: string): string => `done:${key}`;
const conversationsLabel = (n: number): string => `${n.toLocaleString()} ${n === 1 ? 'conversation' : 'conversations'}`;
const messagesLabel = (n: number | null): string =>
  n === null ? '…' : `${n.toLocaleString()} ${n === 1 ? 'message' : 'messages'}`;
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
/** A row action's failure in the list (Done for now, its Undo, Mute conversation, a sender Undo), with Retry. */
interface RowActionError {
  message: string;
  retry(): void;
}
/**
 * After a write from a row (Done for now, Mute conversation, a save in the sender card): the next read of the same page
 * of the row's section decides whether the row left it. Then a save's notice shows, the card closes, and the focus
 * moves to the next row.
 */
interface AfterWrite {
  groupId?: string | undefined;
  key: string;
  bucket: AttentionBucket;
  /** The section's page when the write ended; a turn to another page drops the check. */
  page: number;
  /** The section's rows when the write ended; the check waits for a read that replaces them. */
  rows: readonly InboxConversationRow[];
  /** The row's place in its section, where the focus goes when the row leaves. */
  position: number;
  /** A sender save's notice, shown only when the row left its section. */
  notice: { message: string; undo(): void } | null;
  /** The row's conversation and target, read when the page is refused (`resolveInboxConversationTarget`). */
  conversation: InboxConversationRef;
  targetId: string;
}
/** A row that left its section while its page could not be re-read: held out of the shown page until the next read. */
interface HeldOut {
  groupId?: string | undefined;
  key: string;
  bucket: AttentionBucket;
  rows: readonly InboxConversationRow[];
}
/**
 * A row that stayed in its section while its page could not be re-read: its target's facts as they are now (the
 * target read's `attention`), shown in place of the page's until the next read, so the sender card follows the fact
 * that decides now.
 */
interface FreshFacts extends HeldOut {
  attention: RecordAttention;
}
/**
 * The Contacts a row's sender card may set (compact-inbox-density-and-controls D4): those of the name the trigger
 * shows, as the row's Contact pass found them (every holder of a shared identity): the leading person on a person row,
 * the writer on a channel or group row. The user's own mail ("To …") names one other person only without more
 * recipients; with more it gets none. In Prioritized the Contact must also be the sender that decides the row's
 * section, so a choice never applies to a person the row does not name; a row whose Contact pass found no Contact
 * matches that sender by name. An unresolved sender gets none. The card offers its setting only when exactly one
 * Contact remains.
 */
function cardContactIds(row: InspectionItem): readonly string[] {
  const shown = senderTriggerName(row);
  if (!shown) return [];
  const who = row.who;
  // Undefined outside Prioritized; null when Prioritized could not resolve the deciding sender.
  const deciding = row.attention ? row.attention.sender : undefined;
  if (deciding === null) return [];
  if (who?.kind === 'person' && who.to && who.more > 0) return [];
  const [shared, contact] =
    who?.kind === 'person'
      ? [who.shared, who.contact]
      : who?.kind === 'group'
        ? [who.senderShared, who.senderContact]
        : [];
  const own = shared ? shared.holders.map((holder) => holder.id) : contact ? [contact.id] : [];
  if (deciding === undefined) return own;
  if (own.length)
    return own.length === deciding.contactIds.length && own.every((id) => deciding.contactIds.includes(id))
      ? deciding.contactIds
      : [];
  return deciding.name === shown ? deciding.contactIds : [];
}

/** The person the row visibly names, independent of whether that person may change this row's attention rule. */
function senderProfileContacts(row: InspectionItem): Array<{ id: string; displayName: string }> {
  const who = row.who;
  if (!who) return [];
  const shared = who.kind === 'group' ? who.senderShared : who.shared;
  if (shared) return shared.holders.map((holder) => ({ id: holder.id, displayName: holder.name }));
  const contact = who.kind === 'group' ? who.senderContact : who.kind === 'person' ? who.contact : null;
  if (!contact) return [];
  return [
    { id: contact.id, displayName: contact.name ?? (who.kind === 'group' ? (who.sender ?? who.name) : who.name) },
  ];
}

type InboxMode = 'standard' | 'prioritized';

function inboxMode(view: InboxView, params: URLSearchParams): InboxMode {
  if (FILTERED_VIEWS.has(view)) return 'standard';
  const mode = params.get('mode');
  if (mode === 'standard' || mode === 'prioritized') return mode;
  // Older Standard reader links omit the mode. A list address without a mode uses the new default.
  if (params.has('record') || params.has('group')) return 'standard';
  return 'prioritized';
}

/** The address's parameters for a choice in a view: only All and Unread carry a mode. */
function choiceParams(choice: InboxSourceChoice, view: InboxView, mode: InboxMode): URLSearchParams {
  const next = new URLSearchParams(inboxChoiceToParams(choice));
  if (!FILTERED_VIEWS.has(view)) next.set('mode', mode);
  return next;
}

function InboxViewPage({ pageView, composing = false }: { pageView: InboxView; composing?: boolean }): JSX.Element {
  const repair = useRepairSignIns();
  const [readerTitle, setReaderTitle] = useState<
    (import('../components/inbox/conversationReaderPort').ReaderHeading & { opening: string }) | null
  >(null);
  const [params, setParams] = useNavigationSearchParams();
  const navigateDrilldown = useNavigationNavigate('drilldown');
  const navigateRoot = useNavigationNavigate('root');
  const navigationHistory = useOptionalNavigationHistory();
  const location = useLocation();
  // The composer's pane (add-gmail-compose): a New message, or Edit draft on the record `draft` names.
  const composeDraft = composing ? params.get('draft') : null;
  const composeResume =
    composing && (params.get('resume')?.length ?? 0) <= MAX_COMPOSE_DRAFT_PARAM ? params.get('resume') : null;
  const recordParam = composing ? null : params.get('record');
  // Drafts & Sent (inbox-filters "Drafts & Sent lists drafts and sent messages from every source"): two tabs, each
  // its own address. A local chat draft opens by its id (`draft`) in its editable composer, never as a record.
  const outboxView = pageView === 'drafts' || pageView === 'sent';
  const draftParam = params.get('draft');
  const selectedDraft =
    pageView === 'drafts' && draftParam !== null && draftParam.length > 0 && draftParam.length <= 1024
      ? draftParam
      : null;
  // What the reader pane has open: the composer, a record, else a local draft.
  // A draft's key is prefixed, so a draft whose id is `new` never passes for New message.
  const composeKey =
    composeResume !== null ? `resume:${composeResume}` : composeDraft === null ? 'new' : `draft:${composeDraft}`;
  // An Inbox link saved before unify-teams-shared-surfaces names a Teams conversation by its Microsoft key and native
  // ids. It resolves once to the shared record and group parameters; until then the reader shows nothing.
  const earlierTeamsLink = useEarlierTeamsInboxLink(params, setParams, !composing && !recordParam && !selectedDraft);
  const openedParam = composing
    ? `compose:${composeKey}`
    : (recordParam ?? (selectedDraft ? `draft:${selectedDraft}` : earlierTeamsLink ? 'teams-link' : null));
  // The one Inbox source choice (consolidate-inbox-filters D2): an address naming one wins, else the saved one.
  const { choice, loaded: choiceLoaded } = useInboxUrlChoiceState();
  const mode = inboxMode(pageView, params);
  const selection = useInboxChoice();
  const { setChoice, filtersRowShown, setFiltersRowShown, setSort } = selection;
  const {
    sort: savedSort,
    dateRange,
    setDateRange,
    dateBounds,
    dateRangeVisit,
  } = mode === 'prioritized' ? selection.prioritized : selection;
  const defaultRange = mode === 'prioritized' ? '14-days' : DEFAULT_INBOX_DATE_RANGE;
  const counts = useInboxFilterCounts();
  // Only unread items (inbox-unread-filter): the Unread view's own address, so reload and Back keep it.
  const unreadOnly = pageView === 'unread';
  // All's Unread and Starred filters (move-unread-starred-to-filters D1) are toggles between the existing addresses:
  // `/inbox`, `/inbox/unread`, `/inbox/starred`, and `/inbox/starred?unread=1` for both.
  const starredUnread = pageView === 'starred' && params.get('unread') === '1';
  const unreadOn = unreadOnly || starredUnread;
  const filterToggles = pageView === 'all' || pageView === 'unread' || pageView === 'starred';
  const customDateRange = filterToggles && dateRange !== defaultRange;
  // Standard lists received items; Prioritized groups them by the user's attention rules (inbox-attention).
  // Filtered views have one order of their own: never Prioritized, whatever the address says.
  // People and Attachments (harmonize-inbox-view-controls D5, D6, D10): on All and Unread only, from the address
  // (`contact=<id>` or `people=favorites`, `attachments=1`), never saved. The other views ignore them; the View
  // selector drops them when it opens them.
  const peopleView = pageView === 'all' || pageView === 'unread';
  const filters: InboxFilters = peopleView ? inboxFilterParams(params) : {};
  const contactId = filters.contactId;
  // Favorites (compact-inbox-density-and-controls D5): the People choice of every current Favorite; never with a Contact.
  const favorites = filters.favorites === true;
  const withAttachments = filters.attachments === true;
  const contact = useInboxContact(contactId);
  const [contactGone, setContactGone] = useState(false);
  const [mutedOpen, setMutedOpen] = useState(false);
  // For your information (bucket id `caught-up`) starts collapsed, as Muted by rule does
  // (prioritized-attention-by-turn D8).
  const [caughtUpOpen, setCaughtUpOpen] = useState(false);
  // Needs your attention starts open and can collapse (harmonize-inbox-view-controls D8); no state is saved.
  const [attentionOpen, setAttentionOpen] = useState(true);
  // The one open sender card (compact-inbox-density-and-controls D4), by its row's key and Prioritized section (null
  // outside Prioritized).
  const [senderCardOpen, setSenderCardOpen] = useState<{ key: string; bucket: AttentionBucket | null } | null>(null);
  const [rowError, setRowError] = useState<RowActionError | null>(null);
  const [afterWrites, setAfterWrites] = useState<readonly AfterWrite[]>([]);
  const [heldOut, setHeldOut] = useState<readonly HeldOut[]>([]);
  const [freshFacts, setFreshFacts] = useState<readonly FreshFacts[]>([]);
  const [focusRequest, setFocusRequest] = useState<{ bucket: AttentionBucket; position: number } | null>(null);
  /** A done row whose Done was taken back: the focus moves on once it leaves its group's done list. */
  const [doneFocus, setDoneFocus] = useState<{ groupId: string; key: string; position: number } | null>(null);
  const setMode = (next: InboxMode): void => {
    const value = new URLSearchParams(params);
    value.set('mode', next);
    setParams(value);
  };
  // All sources, Email only and Messaging only span several sources: mail and chats from every account in them.
  const all = choice.kind !== 'source';
  const choiceSource = choice.kind === 'source' ? choice.source : null;
  const accountParam = choice.kind === 'source' ? choice.accountId : null;
  // An address that names a choice must name a valid one; a broken one never falls back to another scope.
  const namesChoice = params.has('only') || params.has('source') || params.has('account');
  const validSource = !namesChoice || inboxChoiceFromParams(params) !== null;
  const visit = useListVisit();
  const visitStore = useNavigationVisitStore();
  const previous = navigationHistory?.back;
  const origin = openedParam && previous ? new URL(previous.href, 'http://brief.local') : null;
  const prior = origin?.searchParams;
  const listScope = JSON.stringify([
    pageView,
    inboxChoiceKey(choice),
    mode,
    contactId ?? null,
    favorites,
    withAttachments,
    unreadOn,
    filterToggles ? dateBounds : null,
  ]);
  // A saved choice need not appear in the list URL. Opening a row writes that
  // choice into the reader URL, so compare effective scope rather than raw params.
  const priorNamesChoice = !!prior && (prior.has('only') || prior.has('source') || prior.has('account'));
  const priorChoice = priorNamesChoice ? inboxChoiceFromParams(prior!) : choice;
  const previousAliasId = previous ? visitStore.get<string>(previous.id, 'inbox:list-origin') : undefined;
  const priorOriginId = previousAliasId ?? previous?.id;
  const matchingPredecessor =
    origin?.pathname === INBOX_VIEW_PATHS[pageView] &&
    priorChoice !== null &&
    inboxChoiceKey(priorChoice) === inboxChoiceKey(choice) &&
    prior !== undefined &&
    inboxMode(pageView, prior) === mode &&
    (unreadOnly || (pageView === 'starred' && prior.get('unread') === '1')) === unreadOn &&
    (peopleView && prior ? inboxFilterParams(prior).contactId : undefined) === contactId &&
    (peopleView && prior ? inboxFilterParams(prior).favorites === true : false) === favorites &&
    (peopleView && prior ? inboxFilterParams(prior).attachments === true : false) === withAttachments;
  const predecessorOriginId =
    matchingPredecessor && priorOriginId && visitStore.get(priorOriginId, 'inbox:list-scope') === listScope
      ? priorOriginId
      : null;
  const currentAliasId = !openedParam ? visitStore.get<string>(visit, 'inbox:list-origin') : undefined;
  const listOriginId =
    predecessorOriginId ??
    (currentAliasId && visitStore.get(currentAliasId, 'inbox:list-scope') === listScope ? currentAliasId : null);
  useEffect(() => {
    if (!navigationHistory) return;
    if (listOriginId) visitStore.set(visit, 'inbox:list-origin', listOriginId);
    // A direct reader visit also owns its adjacent list until another visit takes over.
    else visitStore.set(visit, 'inbox:list-scope', listScope);
  }, [navigationHistory, visit, listOriginId, listScope, visitStore]);
  // The list stays mounted beside its reader. Keep its loaded page and optimistic read row
  // on the originating list visit; the reader and its scroll window own the child visit.
  const listVisit = listOriginId ?? visit;
  const dateListVisit = dateRangeVisit === 0 ? listVisit : `${listVisit}|date:${dateRangeVisit}`;
  // A sort change gets a new cursor slot, even when the user returns to an order paged earlier in this visit.
  const sortListVisit =
    selection.sortRevision === 0 ? dateListVisit : `${dateListVisit}|sort:${selection.sortRevision}`;
  const list = useInspectedList(choiceSource, accountParam, listVisit, listVisit, false, 'inbox', unreadOnly);
  useEffect(() => {
    if (!list.coverageReady) return;
    const shown = new Set(
      list.summaries.filter((account) => account.phase !== 'cleanup-pending').map((account) => account.accountId ?? ''),
    );
    purgeRemovedInboxAccounts(shown);
    // A warm first page never shows a removed account (speed-inbox-and-unread D3).
    warmPages.keepOnly(shown);
  }, [list.coverageReady, list.summaries]);
  const feed = useInboxFeed(
    false,
    list.summaries,
    list.summariesReady,
    listVisit,
    listVisit,
    unreadOnly,
    list.unreadCounts,
  );
  // Starred (inbox-filters "Starred lists conversations starred in a source or in Brief") has its own list read; its
  // reader resolves targets under the Starred view.
  const starredView = pageView === 'starred';
  // Threads (inbox-filters "Threads in Inbox follows the source choice") lists the Chat thread feed; its reader
  // resolves only feed messages, under the Threads view (ruling K20).
  const threadsView = pageView === 'threads';
  // All and Unread list grouped conversations; Starred, Threads, Drafts and Sent read lists of their own.
  const groupedView = !starredView && !threadsView && !outboxView;
  const [threadRefreshes, setThreadRefreshes] = useState(0);
  const scope: InboxConversationScope = {
    mode,
    unread: unreadOn,
    // A filtered view resolves its reader's targets under its own eligibility (Drafts, Sent: their messages).
    ...(FILTERED_VIEWS.has(pageView) ? { view: pageView } : {}),
    ...inboxChoiceScope(choice),
  };
  // All sources, Email only and Messaging only read beside their coverage: main already leaves out deleting and
  // disconnecting accounts there. A single source still waits, since hiding one in cleanup is this view's job
  // (speed-inbox-and-unread D4). Nothing reads before the choice is known, so a saved choice never shows All first.
  // The accounts a single-source choice describes: the chosen account, or with none chosen every account of the
  // source. Main lists only the visible ones; the source is hidden here only when every one of them is being deleted.
  const sourceSummaries = all
    ? []
    : accountParam !== null
      ? list.accounts.filter((value) => value.accountId === accountParam)
      : list.accounts;
  const hiddenSource =
    sourceSummaries.length > 0 && sourceSummaries.every((value) => value.phase === 'cleanup-pending');
  const readyToRead = choiceLoaded && validSource && (all || (list.coverageReady && !hiddenSource));
  // Sort (harmonize-inbox-view-controls D4) orders All and Unread only, Standard and each Prioritized bucket alike; a
  // new order is a new list key, so the list opens on page 1. The reader's target never depends on the order, so `scope`
  // (its request) leaves it out and an open conversation stays open.
  const sortedView = pageView === 'all' || pageView === 'unread' ? pageView : null;
  const listSort = sortedView ? inboxListSort(sortedView, savedSort) : null;
  // People narrows the list to one Contact's whole conversations, or to every Favorite's (D5), and Attachments to the
  // conversations with a reported attachment (D6); like Sort, the reader's `scope` leaves them out.
  const narrowed = {
    ...(listSort ? { sort: listSort } : {}),
    ...(contactId ? { contactId } : {}),
    ...(favorites ? { favorites: true as const } : {}),
    ...(withAttachments ? { attachments: true as const } : {}),
    ...(filterToggles ? { dateBounds } : {}),
  };
  const standard = useInboxConversationPages(
    { ...scope, ...narrowed, mode: 'standard' },
    mode === 'standard' && readyToRead && groupedView,
    sortListVisit,
    sortListVisit,
  );
  const priorityWindows = useInboxPriorityWindows(
    { ...scope, ...narrowed, mode: 'prioritized', bucket: 'attention' },
    mode === 'prioritized' && readyToRead,
    sortListVisit,
    attentionOpen,
  );
  const { attention } = priorityWindows;
  // Each group's "N done" and its done conversations (add-inbox-priorities 6.4), in the section's source, account and
  // All/Unread scope; the People, Attachments and Sort choices do not narrow them.
  const priorityDone = usePriorityDone(
    { ...inboxChoiceScope(choice), ...(unreadOn ? { unread: true } : {}) },
    mode === 'prioritized' && readyToRead,
    // Every change that moves the section's generation (a read, a rule, a mute) moves the done counts and lists too.
    attention.generation,
  );
  // For your information reads its count while collapsed and its page only when opened.
  const caughtUp = useInboxConversationPages(
    { ...scope, ...narrowed, mode: 'prioritized', bucket: 'caught-up' },
    mode === 'prioritized' && readyToRead,
    sortListVisit,
    sortListVisit,
    caughtUpOpen,
  );
  const mutedView = useInboxConversationPages(
    { ...scope, ...narrowed, mode: 'prioritized', bucket: 'muted' },
    mode === 'prioritized' && readyToRead,
    sortListVisit,
    sortListVisit,
    mutedOpen,
  );
  /** A Prioritized section's own pages. */
  const sectionPages = (bucket: AttentionBucket) =>
    bucket === 'muted' ? mutedView : bucket === 'caught-up' ? caughtUp : attention;
  /**
   * A section's rows as shown: less the rows held out after a write on a page that could not be re-read, and with a
   * kept row's facts as its target read them then.
   */
  const shownSectionRows = <T extends InspectionItem>(bucket: AttentionBucket, rows: T[]): T[] => {
    const held = heldOut.filter((value) => value.bucket === bucket);
    const fresh = freshFacts.filter((value) => value.bucket === bucket);
    if (!held.length && !fresh.length) return rows;
    return rows.flatMap((row) => {
      if (held.some((value) => value.key === row.id)) return [];
      const facts = fresh.find((value) => value.key === row.id)?.attention;
      return [facts ? { ...row, attention: facts } : row];
    });
  };
  const sectionPager = (bucket: AttentionBucket, title: string): JSX.Element | null => {
    const { pages, rows, total } = sectionPages(bucket);
    const rowCount = shownSectionRows(bucket, rows).length;
    if (rowCount === 0 && !pages.hasPrevious) return null;
    return (
      <InboxPager
        inHeading
        index={pages.index}
        pageSize={INBOX_PAGE_SIZE}
        rowCount={rowCount}
        total={total}
        hasPrevious={pages.hasPrevious}
        hasNext={pages.hasNext}
        loading={pages.loading}
        onPrevious={pages.previous}
        onNext={pages.next}
        label={`${title} conversations`}
        noun="conversations"
      />
    );
  };
  const prioritized = {
    ...attention,
    attention: attention.pages,
    caughtUp: { ...caughtUp.pages, rows: caughtUp.rows },
    caughtUpTotal: caughtUp.total,
    muted: { ...mutedView.pages, rows: mutedView.rows },
    mutedTotal: mutedView.total,
    mutedMessages: mutedView.messageTotal,
    // What the page shows (intro cards, focus): a held-out row is not among them.
    allRows: [
      ...shownSectionRows('attention', attention.rows),
      ...(caughtUpOpen ? shownSectionRows('caught-up', caughtUp.rows) : []),
      ...(mutedOpen ? shownSectionRows('muted', mutedView.rows) : []),
    ],
    reload: () => {
      attention.reload();
      caughtUp.reload();
      mutedView.reload();
    },
  };
  const view = mode === 'prioritized' ? prioritized : standard;
  const starred = useInboxListPages<InboxStarredRow, InboxStarredPage>({
    key: `starred|${inboxChoiceKey(choice)}|${starredUnread ? 'unread' : 'all'}|${dateBounds.from}|${dateBounds.before}`,
    enabled: starredView && readyToRead,
    historyKey: dateListVisit,
    visit: dateListVisit,
    read: async (cursor, lane = 'foreground') => {
      const page = await (lane === 'background' ? brief('background') : brief()).inboxStarred({
        choice,
        limit: INBOX_PAGE_SIZE,
        ...(cursor ? { cursor } : {}),
        ...(starredUnread ? { unread: true } : {}),
        dateBounds,
      });
      return { items: page.rows, nextCursor: page.nextCursor, meta: page };
    },
  });
  // Drafts or Sent, under the choice. A draft saved or removed moves Drafts; a Chat Favorite never moves either.
  const outbox = useInboxListPages<OutboxEntry, InboxOutboxPage>({
    key: `${pageView}|${inboxChoiceKey(choice)}`,
    enabled: outboxView && readyToRead,
    historyKey: listVisit,
    visit: listVisit,
    chatKinds: ['drafts'],
    composeChanges: pageView === 'drafts',
    read: async (cursor, lane = 'foreground') => {
      const request = { choice, limit: INBOX_PAGE_SIZE, ...(cursor ? { cursor } : {}) };
      const reader = lane === 'background' ? brief('background') : brief();
      const page = await (pageView === 'sent' ? reader.inboxSent(request) : reader.inboxDrafts(request));
      return { items: page.rows, nextCursor: page.next, meta: page };
    },
  });
  // The listed row of the open local draft, for its source bar.
  const openDraftRow = selectedDraft ? outbox.rows.find((row) => row.draftId === selectedDraft) : undefined;
  // The listed Gmail draft the reader has open, for Edit draft (add-gmail-compose): never another message of its thread.
  const openMailDraftId =
    pageView === 'drafts' && recordParam
      ? (outbox.rows.find(
          (row) => row.kind === 'mail-draft' && row.recordId === recordParam && editsDraftInBrief(row.source),
        )?.recordId ?? null)
      : null;
  // The three-line row of a Starred conversation, keyed by its group as All's rows are. Kept while the rows are,
  // since the intro cards (usePersonCards) start a new cache for a new array.
  const starredRows = useMemo(
    () => starred.rows.map((group) => ({ ...group.representative, id: group.key, unread: group.unreadCount > 0 })),
    [starred.rows],
  );
  // Every listed group by its key, for its row's star and the reader's (a re-read list carries the stored stars).
  const listedGroups = new Map<string, InboxConversationRow>(
    [...standard.groups, ...attention.groups, ...caughtUp.groups, ...mutedView.groups, ...starred.rows].map((group) => [
      group.key,
      group,
    ]),
  );
  const rowStar = (key: string): InboxStarProps | undefined => {
    const group = listedGroups.get(key);
    return group
      ? {
          conversation: group.conversation,
          origins: group.stars,
          starred: group.starred,
          hiddenOrigins: group.hiddenStars,
        }
      : undefined;
  };
  const standardCounts = new Map(standard.groups.map((group) => [group.key, group.messageCount]));
  const sectionCounts: Record<AttentionBucket, Map<string, number>> = {
    attention: new Map(attention.groups.map((group) => [group.key, group.messageCount])),
    'caught-up': new Map(caughtUp.groups.map((group) => [group.key, group.messageCount])),
    muted: new Map(mutedView.groups.map((group) => [group.key, group.messageCount])),
  };
  const shownRows = starredView ? starredRows : mode === 'prioritized' ? prioritized.allRows : view.rows;
  const [target, setTarget] = useState<InboxConversationTarget | null>(null),
    [recordRow, setRecordRow] = useState<InspectionItem | null>(null),
    [displayed, setDisplayed] = useState<{ opening: string; id: string } | null>(null);
  let selectedGroup: InboxConversationRef | undefined;
  try {
    const raw = params.get('group');
    if (raw) {
      const parsed = INBOX_SCHEMA.conversation.safeParse(JSON.parse(raw));
      if (parsed.success) selectedGroup = parsed.data;
    }
  } catch {
    /* Invalid URL identities are refused below. */
  }
  const listRef = useRef<HTMLOListElement>(null);
  const caughtUpRef = useRef<HTMLOListElement>(null);
  const mutedRef = useRef<HTMLOListElement>(null);
  // Intro cards read each Contact once per list page.
  const personCards = usePersonCards(shownRows);
  usePageFocus(
    listRef,
    starredView ? starred.turns : outboxView ? outbox.turns : view.pages.turns,
    starredView ? starred.restoredFocusId : outboxView ? outbox.restoredFocusId : view.restoreFocusId,
    outboxView ? outbox.rows.length : shownRows.length,
    !openedParam,
  );
  // New records arriving at the top (a sync, a quiet page-1 re-read) stay in
  // view when the list was at its top: the browser's scroll anchoring would
  // otherwise keep the older rows in place and push the new ones out of sight.
  // A list scrolled into its middle keeps its position.
  const atTop = useRef(true);
  useLayoutEffect(() => {
    const node = listRef.current;
    if (node && atTop.current && node.scrollTop !== 0) node.scrollTop = 0;
  }, [view.rows, starred.rows, outbox.rows]);
  const anchorScope = `${pageView}:${inboxChoiceKey(choice)}`;
  useVisitRowAnchor(
    listRef,
    listVisit,
    `inbox:${anchorScope}:${mode}`,
    starredView
      ? starred.loaded && !starred.error
      : outboxView
        ? outbox.loaded && !outbox.error
        : groupedView &&
          view.pages.loaded &&
          !view.pages.error &&
          (mode !== 'prioritized' || priorityWindows.windowsReady),
    starredView
      ? `${starred.index}:${starred.rows.map((row) => row.key).join('\u0000')}`
      : outboxView
        ? `${outbox.index}:${outbox.rows.map((row) => row.id).join('\u0000')}`
        : `${mode === 'prioritized' ? priorityWindows.position : view.pages.index}:${view.rows.map((row) => row.id).join('\u0000')}`,
  );
  useVisitRowAnchor(
    caughtUpRef,
    listVisit,
    `inbox:${anchorScope}:caught-up`,
    groupedView && caughtUpOpen && caughtUp.pages.loaded && !caughtUp.pages.error,
    `${caughtUp.pages.index}:${caughtUp.rows.map((row) => row.id).join('\u0000')}`,
  );
  useVisitRowAnchor(
    mutedRef,
    listVisit,
    `inbox:${anchorScope}:muted`,
    groupedView && mutedOpen && mutedView.pages.loaded && !mutedView.pages.error,
    `${mutedView.pages.index}:${mutedView.rows.map((row) => row.id).join('\u0000')}`,
  );
  // The lower section the user just opened from its header (add-inbox-priorities D11). Once its first page is in, the
  // pane scrolls that section's header to the top if its first row is out of view. It happens once per open; the
  // section's later reads, its pages and the app's own opens never scroll.
  const revealSection = useRef<'caught-up' | 'muted' | null>(null);
  useLayoutEffect(() => {
    const bucket = revealSection.current;
    if (!bucket) return;
    const pages = (bucket === 'caught-up' ? caughtUp : mutedView).pages;
    if (!pages.loaded && !pages.error) return;
    revealSection.current = null;
    const list = (bucket === 'caught-up' ? caughtUpRef : mutedRef).current;
    if (list) revealInboxSection(list);
  });
  const listHeading = useRef<HTMLHeadingElement>(null);
  const readerHeading = useRef<HTMLHeadingElement>(null);
  const focusList = !openedParam && (location.state as { focusList?: boolean } | null)?.focusList === true;
  const focusTimer = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!focusList) return;
    window.clearTimeout(focusTimer.current);
    focusTimer.current = window.setTimeout(() => listHeading.current?.focus(), 0);
  }, [focusList, location.key]);
  useEffect(() => () => window.clearTimeout(focusTimer.current), []);
  // Back from a closed composer: focus the list heading, or the reader's when this visit has one open.
  const returnFocus = useRef(openedParam);
  returnFocus.current = openedParam;
  useEffect(() => {
    if (!visitStore.get<boolean>(visit, FOCUS_ON_RETURN)) return;
    visitStore.update<boolean>(visit, FOCUS_ON_RETURN, () => undefined);
    const timer = window.setTimeout(() => (returnFocus.current ? readerHeading : listHeading).current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [visit, visitStore]);
  const readerPositions = visitStore;
  const originId = useRef<string | null>(null);
  const previousRecord = useRef<string | null>(openedParam);
  useEffect(() => {
    if (!recordParam) return;
    const pane = readerHeading.current?.closest<HTMLElement>('.brief-inbox__reader-pane');
    if (!pane) return;
    const slot = `inbox-reader-scroll:${recordParam}`;
    const saved = readerPositions.get<number>(visit, slot);
    let restoring = saved !== undefined;
    let activatedControl = false;
    const remember = () => readerPositions.set(visit, slot, pane.scrollTop);
    const restore = () => {
      if (restoring && saved !== undefined) pane.scrollTop = saved;
    };
    const onScroll = () => {
      if (!restoring && !activatedControl) remember();
    };
    const onUserScroll = () => {
      restoring = false;
      activatedControl = false;
      remember();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.target === pane) {
        onUserScroll();
        return;
      }
      if (!activatedControl) remember();
      restoring = false;
      activatedControl = true;
    };
    const onClick = (event: MouseEvent) => {
      if (event.target === pane || activatedControl) return;
      remember();
      restoring = false;
      activatedControl = true;
    };
    pane.addEventListener('scroll', onScroll, { passive: true });
    for (const type of ['wheel', 'touchmove', 'keydown']) pane.addEventListener(type, onUserScroll, { passive: true });
    pane.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
    pane.addEventListener('click', onClick, { capture: true, passive: true });
    let frame = 0;
    const observer = new MutationObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(restore);
    });
    observer.observe(pane, { childList: true, subtree: true });
    restore();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      pane.removeEventListener('scroll', onScroll);
      for (const type of ['wheel', 'touchmove', 'keydown']) pane.removeEventListener(type, onUserScroll);
      pane.removeEventListener('pointerdown', onPointerDown, true);
      pane.removeEventListener('click', onClick, true);
    };
  }, [visit, recordParam, readerPositions]);

  // Prioritized reads use source coverage and their own counts. Standard Inbox
  // counts may fail independently and must not hold its reader behind them.
  const coverageReady = mode === 'prioritized' ? list.coverageReady : list.summariesReady;
  const standardCountsReady = list.summariesReady;
  const coverageUnavailable = !list.coverageReady && !!list.error;
  // All sources and the groups have no account of their own: every feed account in them is.
  const validAccount = all || accountParam === null || list.accounts.some((value) => value.accountId === accountParam);
  const validRecord = recordParam === null || (recordParam.length > 0 && recordParam.length <= 65_536);
  const coveragePending = validSource && !all && accountParam !== null && !coverageReady;
  const selectedRecord = validSource && validAccount && validRecord && !hiddenSource ? recordParam || null : null;
  const invalidGroup = params.has('group') && !selectedGroup;
  const bucketParam = params.get('bucket');
  const selectedScope: InboxConversationScope =
    mode === 'prioritized' && bucketParam === DONE_BUCKET
      ? { ...scope, mode: 'standard' }
      : {
          ...scope,
          ...(mode === 'prioritized' && PRIORITIZED_BUCKETS.includes(bucketParam as AttentionBucket)
            ? { bucket: bucketParam as AttentionBucket }
            : {}),
        };
  // A conversation opened before an Unread or Starred toggle stays open (move-unread-starred-to-filters): when the new
  // list's scope does not hold it, the reader resolves it under the other list's (All or Starred, in Standard).
  const readerFallback: InboxConversationScope | undefined = !filterToggles
    ? undefined
    : starredView
      ? { mode: 'standard', unread: unreadOn, ...inboxChoiceScope(choice) }
      : { view: 'starred', mode: 'standard', unread: unreadOn, ...inboxChoiceScope(choice) };
  const sameTargetScope = (wanted: InboxConversationScope): boolean =>
    !!target &&
    target.scope.source === wanted.source &&
    target.scope.group === wanted.group &&
    target.scope.accountId === wanted.accountId &&
    (target.scope.view ?? null) === (wanted.view ?? null) &&
    (target.scope.mode ?? 'standard') === (wanted.mode ?? 'standard') &&
    !!target.scope.unread === !!wanted.unread &&
    (!wanted.bucket || target.scope.bucket === wanted.bucket);
  const matchingTarget =
    target?.recordId === selectedRecord &&
    (sameTargetScope(selectedScope) || (!!readerFallback && sameTargetScope(readerFallback)))
      ? target
      : null;
  const selectedBucket =
    bucketParam === DONE_BUCKET ? DONE_BUCKET : (selectedScope.bucket ?? matchingTarget?.scope.bucket);
  const rowSelected = (
    group: InboxConversationRow | undefined,
    bucket?: AttentionBucket | typeof DONE_BUCKET,
  ): boolean => {
    if (!group || (bucket && selectedBucket && bucket !== selectedBucket)) return false;
    if (matchingTarget) return matchingTarget.key === group.key;
    if (!selectedRecord || !selectedGroup) return false;
    const { conversation } = group;
    return (
      conversation.source === selectedGroup.source &&
      conversation.accountId === selectedGroup.accountId &&
      conversation.identity.kind === selectedGroup.identity.kind &&
      conversation.identity.id === selectedGroup.identity.id
    );
  };
  const readerOpening = JSON.stringify([location.key, selectedRecord, selectedScope, selectedGroup]);
  const [widthChoice, setWidthChoice] = useState<{ opening: string; expanded: boolean } | null>(null);
  useEffect(() => {
    setWidthChoice((current) => (current?.opening === readerOpening ? current : null));
  }, [readerOpening]);
  const readerExpanded = !!recordParam && !composing && widthChoice?.opening === readerOpening && widthChoice.expanded;
  const currentReaderOpening = useRef(readerOpening);
  currentReaderOpening.current = readerOpening;

  const listedReaderGroup = matchingTarget ? listedGroups.get(matchingTarget.key) : undefined;
  const readerStars = useReaderStars(
    matchingTarget,
    listedReaderGroup
      ? {
          stars: listedReaderGroup.stars,
          starred: listedReaderGroup.starred,
          ...(listedReaderGroup.hiddenStars ? { hiddenStars: listedReaderGroup.hiddenStars } : {}),
        }
      : undefined,
  );
  const selectedRow = recordRow?.id === selectedRecord ? recordRow : null;
  useEffect(() => {
    if (!selectedRecord || !selectedRow) return;
    const label = selectedRow.title?.trim() || selectedRow.label?.trim() || selectedRow.who?.name.trim();
    if (label) navigationHistory?.setLabel(label);
  }, [selectedRecord, selectedRow, navigationHistory?.setLabel]);
  // Choosing a row draws it read until a list read carries another unread count for it (speed-inbox-and-unread D5).
  const listedUnread = new Map([
    ...standard.groups.map((group) => [readKey(group.key), group.unreadCount] as const),
    ...attention.groups.map((group) => [readKey(group.key, 'attention'), group.unreadCount] as const),
    ...caughtUp.groups.map((group) => [readKey(group.key, 'caught-up'), group.unreadCount] as const),
    ...mutedView.groups.map((group) => [readKey(group.key, 'muted'), group.unreadCount] as const),
    ...starred.rows.map((group) => [readKey(group.key), group.unreadCount] as const),
  ]);
  const { jobs } = useChatState();
  const reads = useReadState(
    selectedRow ? [selectedRow] : [],
    // Opening a Drafts or Sent row marks nothing read, on choosing or on display.
    !outboxView && matchingTarget?.qualifying && displayed?.opening === location.key && displayed.id === selectedRecord
      ? selectedRecord
      : null,
    selectedRecord,
    { listed: listedUnread, jobs },
  );
  const listMessageTotal =
    mode === 'standard'
      ? standard.messageTotal
      : attention.messageTotal !== null && caughtUp.messageTotal !== null && mutedView.messageTotal !== null
        ? attention.messageTotal + caughtUp.messageTotal + mutedView.messageTotal
        : null;
  // An explicit link can open a reader outside the date range. Its read state must not adjust the list's total.
  const readerTime = selectedRow?.timestamp;
  const readerInRange =
    !selectedRow || (readerTime != null && readerTime >= dateBounds.from && readerTime < dateBounds.before);
  const unreadAdjustment =
    unreadOnly && !contactId && !favorites && !withAttachments && readerInRange ? reads.delta : 0;
  const selectedUnread = selectedRow ? reads.unreadOf(selectedRow) : undefined;
  // Drafts and sent messages are the user's own: their reader offers no read toggle.
  const toggleRead =
    !outboxView && selectedRow && selectedUnread !== undefined
      ? (): void => reads.mark(selectedRow.id, selectedUnread)
      : null;
  useToggleReadKey(toggleRead);
  // The accounts the menu offers and names: every Inbox account not being deleted (useInboxFeed's list).
  const menuAccounts = feed.accounts.flatMap((value) =>
    value.accountId ? [{ accountId: value.accountId, source: value.source as InboxSource, label: value.label }] : [],
  );
  const choiceLabel = inboxChoiceLabel(choice, menuAccounts);
  // A new choice keeps the view (its path) and, on All and Unread, the order; it closes the reader.
  // The Filters button names how many filters narrow the list (harmonize-inbox-view-controls D2).
  // Unread and Starred on count once each (move-unread-starred-to-filters D3); People and Attachments are off on Starred.
  const activeFilters =
    activeFilterCount(choice, filters) + Number(unreadOn) + Number(starredView) + Number(customDateRange);
  /**
   * What the People and Attachments filters keep, for the empty states ("with Anna and attachments", "with a
   * Favorite"); null without.
   */
  const peopleNarrowedBy = contactId ? `with ${contact.name ?? 'this Contact'}` : favorites ? 'with a Favorite' : null;
  const narrowedBy = peopleNarrowedBy
    ? `${peopleNarrowedBy}${withAttachments ? ' and attachments' : ''}`
    : withAttachments
      ? 'with attachments'
      : null;
  /** The list's address under a choice and filters: the reader closes, the view, mode and composer stay. */
  const listParams = (next: InboxSourceChoice, nextFilters: InboxFilters): URLSearchParams => {
    const value = setInboxFilterParams(choiceParams(next, pageView, mode), nextFilters);
    // Starred keeps Unread on, and the mode of All for when Starred goes off.
    if (starredUnread) value.set('unread', '1');
    const kept = params.get('mode');
    if (starredView && (kept === 'standard' || kept === 'prioritized')) value.set('mode', kept);
    // The composer beside the list keeps its draft: a choice changes the list only.
    if (composeDraft !== null) value.set('draft', composeDraft);
    if (composeResume !== null) value.set('resume', composeResume);
    return value;
  };
  // A source choice keeps the People and Attachments filters: the filters combine.
  const chooseAndNavigate = (next: InboxSourceChoice): void => {
    setChoice(next);
    setParams(listParams(next, filters));
  };
  // One People choice at a time: a Contact or Favorites replaces the other, and Everyone clears both. Attachments stays.
  const { contactId: _chosen, favorites: _favorites, ...otherFilters } = filters;
  const choosePeople = (pick: InboxPeoplePick): void => {
    setContactGone(false);
    setParams(
      listParams(
        choice,
        pick.kind === 'contact'
          ? { ...otherFilters, contactId: pick.id }
          : pick.kind === 'favorites'
            ? { ...otherFilters, favorites: true }
            : otherFilters,
      ),
    );
  };
  // The People popup's Favorites count: the People page's bounded Favorites total, read each time the Filters row
  // opens on All or Unread and each time the People popup opens (`favoritesRead`), so a Favorite added, removed or
  // hidden since then shows. Null (no number) while it is pending or when the read fails.
  const [favoritesCount, setFavoritesCount] = useState<number | null>(null);
  const [favoritesRead, setFavoritesRead] = useState(0);
  const peopleRowShown = filtersRowShown && peopleView;
  useEffect(() => {
    setFavoritesCount(null);
    if (!peopleRowShown) return;
    let live = true;
    void brief()
      .listPeopleFavoritesPage({ limit: 1 })
      .then(
        (page) => live && setFavoritesCount(page.total),
        () => live && setFavoritesCount(null),
      );
    return () => {
      live = false;
    };
  }, [peopleRowShown, favoritesRead]);
  const { attachments: _attachments, ...withoutAttachments } = filters;
  const toggleAttachments = (): void =>
    setParams(listParams(choice, withAttachments ? withoutAttachments : { ...filters, attachments: true }));
  // The mode All and Unread open in: their own, or on Starred the one its address kept, else Prioritized (the default).
  const keptMode = params.get('mode');
  const allMode: InboxMode = !starredView
    ? mode
    : keptMode === 'standard' || keptMode === 'prioritized'
      ? keptMode
      : 'prioritized';
  /**
   * The address with Unread and Starred as given (move-unread-starred-to-filters D1): the source choice, mode, open
   * conversation and filters stay. Starred clears People and Attachments (D3) and keeps the mode for when it goes off;
   * All and Unread name their mode, so a carried record never changes it.
   */
  const toggleAddress = (unread: boolean, starredNext: boolean) => {
    const next = new URLSearchParams(params);
    // The compose route holds All's list only, so a toggle leaves the composer as choosing a row does: the view opens as
    // a new entry, and Back returns to the composer on its draft. `draft` and `resume` mean nothing outside that route.
    for (const key of ['unread', 'draft', 'resume']) next.delete(key);
    if (starredNext) {
      setInboxFilterParams(next, {});
      if (unread) next.set('unread', '1');
    } else next.set('mode', allMode);
    const search = next.toString();
    return {
      pathname: INBOX_VIEW_PATHS[starredNext ? 'starred' : unread ? 'unread' : 'all'],
      search: search ? `?${search}` : '',
    };
  };
  // A toggle opens page 1 as a new history entry, and keeps the focus on the toggle in the new page.
  const toggleFilter = (which: 'unread' | 'starred'): void => {
    const unread = which === 'unread' ? !unreadOn : unreadOn;
    const starredNext = which === 'starred' ? !starredView : starredView;
    if (starredNext && !starredView) setContactGone(false);
    navigateDrilldown(toggleAddress(unread, starredNext), { state: { listVisit: true, focusFilter: which } });
  };
  const focusFilter = (location.state as { focusFilter?: 'unread' | 'starred' | 'date' } | null)?.focusFilter;
  useEffect(() => {
    if (!focusFilter) return;
    document
      .querySelector<HTMLElement>(
        focusFilter === 'date' ? '[data-testid="inbox-date-range"]' : `[data-testid="inbox-filter-${focusFilter}"]`,
      )
      ?.focus();
    // The marker is used once: it leaves this entry's state, so a later Back or Forward to the entry does not move the
    // focus to the toggle again.
    navigateDrilldown(
      { pathname: location.pathname, search: location.search, hash: location.hash },
      { replace: true, state: { focusFilter: undefined } },
    );
  }, [focusFilter, location.key]);
  // Clear filters: All sources, Unread and Starred off, no People and no Attachments filter; All, Prioritized /
  // Standard and Sort stay.
  const clearFilters = (): void => {
    setChoice(INBOX_ALL_CHOICE);
    if (filterToggles) setDateRange(defaultRange);
    if (starredView && allMode === 'prioritized') selection.prioritized.setDateRange('14-days');
    setContactGone(false);
    if (unreadOn || starredView) {
      // Unread or Starred off is another address: All, in the mode All had, on page 1.
      const next = new URLSearchParams({ mode: allMode });
      navigateDrilldown(
        { pathname: INBOX_VIEW_PATHS.all, search: `?${next.toString()}` },
        { state: { listVisit: true, focusFilter: 'date' } },
      );
      return;
    }
    setParams(listParams(INBOX_ALL_CHOICE, {}));
  };
  // A Contact deleted or merged while chosen, or named by an old address (Back, reload): the filter clears, with a
  // notice, and the list returns to the source choice.
  useEffect(() => {
    if (!contactId || !contact.gone) return;
    setContactGone(true);
    const next = new URLSearchParams(params);
    next.delete('contact');
    setParams(next, { replace: true });
  }, [contactId, contact.gone, params, setParams]);
  // A thread opens its root record in the reader, resolved under the Threads view (only feed messages resolve). It
  // marks nothing read on choosing: the reader's display rule applies, as for any opening without a choice.
  const openThread = (thread: ChatThread, recordId: string): void => {
    originId.current = null;
    const next = choiceParams(choice, pageView, mode);
    next.set('record', recordId);
    next.set(
      'group',
      JSON.stringify({
        source: thread.source,
        accountId: thread.accountId,
        identity: { kind: 'native', id: thread.nativeConversationId },
      }),
    );
    navigateDrilldown({ search: `?${next.toString()}` });
  };
  // The accounts the choice spans, for coverage and Check Status.
  const choiceSources: readonly string[] = inboxChoiceSources(choice);
  const scopeAccounts = feed.accounts.filter((value) => choiceSources.includes(value.source));
  const selectionUnavailable =
    !!recordParam &&
    (!validSource || !validRecord || (!validAccount && !coveragePending) || hiddenSource || invalidGroup);
  const listLabel = `${choiceLabel} ${pageView === 'drafts' ? 'drafts' : pageView === 'sent' ? 'sent messages' : 'conversations'}`;
  const checkRows = list.syncStatuses.rows.filter((row) =>
    menuAccounts.some((account) => account.accountId === row.accountId && account.source === row.source),
  );
  // An account's own name before its facts when the coverage describes several.
  const named = (value: { label: string }): string => (sourceSummaries.length > 1 ? `${value.label}: ` : '');
  // Each account's name, for a row's third line.
  const accountLabels = new Map(list.summaries.map((value) => [value.accountId ?? '', value.label]));
  const coverage = !coverageReady ? (
    <p role={coverageUnavailable ? 'alert' : 'status'}>
      {coverageUnavailable ? 'Source coverage unavailable.' : 'Loading source coverage…'}
    </p>
  ) : all ? (
    scopeAccounts.length ? (
      <p data-testid="inbox-all-coverage">
        {standardCountsReady
          ? `${scopeAccounts.reduce((sum, value) => sum + value.count, 0).toLocaleString()} Inbox items · `
          : ''}
        {scopeAccounts.length} {scopeAccounts.length === 1 ? 'account' : 'accounts'} · {feedSourceNames(scopeAccounts)}
      </p>
    ) : (
      <p>
        No {choice.kind === 'group' ? (choice.group === 'email' ? 'mail' : 'messages') : 'mail or messages'} source is
        connected.
      </p>
    )
  ) : sourceSummaries.length ? (
    sourceSummaries.map((summary) => (
      <Fragment key={summary.accountId ?? ''}>
        <p data-testid="inbox-coverage">
          {named(summary)}
          {standardCountsReady ? `${summary.count.toLocaleString()} Inbox items · ` : ''}
          {summary.enabled ? 'Connected' : 'Disconnected'} ·{' '}
          {summary.phase === 'cleanup-pending'
            ? 'Deletion pending; records hidden'
            : summary.phase === 'importing'
              ? 'Import incomplete; committed records shown'
              : summary.phase}
        </p>
        {!summary.enabled &&
        (summary.count > 0 || (mode === 'prioritized' && !standardCountsReady)) &&
        summary.phase !== 'cleanup-pending' ? (
          <p>Retained Content remains readable.</p>
        ) : null}
        {summary.pendingBodies || summary.pendingAttachments || summary.failedAttachments ? (
          <p>
            {summary.pendingBodies} bodies incomplete · {summary.pendingAttachments} attachments pending ·{' '}
            {summary.failedAttachments} attachments need attention
          </p>
        ) : null}
        {summary.lowerBound ? (
          <p>
            Import window starts {formatDay(summary.lowerBound)}
            {summary.upperBound ? ` and reaches ${formatDay(summary.upperBound)}` : ''}.
          </p>
        ) : null}
      </Fragment>
    ))
  ) : (
    <p>No source coverage is available for this selection.</p>
  );

  useEffect(() => {
    if (!previousRecord.current && openedParam) {
      const timer = window.setTimeout(() => {
        readerHeading.current?.focus();
        readerHeading.current?.scrollIntoView?.({ block: 'start' });
      }, 0);
      previousRecord.current = openedParam;
      return () => window.clearTimeout(timer);
    }
    if (previousRecord.current && !openedParam) {
      const restoreId = originId.current;
      const timer = window.setTimeout(() => {
        const row = Array.from(document.querySelectorAll<HTMLElement>('[data-inbox-record]')).find(
          (element) => element.dataset.inboxRecord === restoreId,
        );
        (row ?? listHeading.current)?.focus();
      }, 0);
      previousRecord.current = openedParam;
      return () => window.clearTimeout(timer);
    }
    previousRecord.current = openedParam;
  }, [openedParam]);

  /**
   * A row's Mark as read / Mark as unread (harmonize-inbox-view-controls D7): Brief's choice for the whole conversation
   * or its target, drawn at once; it opens nothing. Under Unread a row marked read stays on the page, as a chosen one does.
   */
  const rowReadAction = (id: string, bucket: AttentionBucket | undefined, unreadNow: boolean) => {
    const group = (starredView ? starred.rows : bucket ? sectionPages(bucket).groups : standard.groups).find(
      (row) => row.key === id,
    );
    if (!group) return undefined;
    const time =
      group.targetTimestamp === undefined && group.targetId === group.representative.id
        ? group.representative.timestamp
        : group.targetTimestamp;
    if (!unreadNow && !hasReadStatus(time)) return undefined;
    return {
      onToggle: (): void => {
        if (!unreadNow && !hasReadStatus(time)) return;
        const chosen = chosenOf(group, bucket);
        // A double click is one action: no input while the row's read runs (final review).
        if (reads.groupBusy(chosen.key)) return;
        if (!unreadNow) {
          reads.markGroupUnread(chosen);
          return;
        }
        // A Starred row reads what Starred lists, archived starred mail included.
        reads.markGroupRead(chosen, starredView ? 'starred' : undefined);
        if (!starredView) (mode === 'prioritized' ? sectionPages(bucket ?? 'attention') : standard).hold(id);
      },
    };
  };
  const selectRecord = (id: string, bucket?: AttentionBucket, recordId?: string): void => {
    // A Starred row opens its latest starred held message (its target), read under the Starred view; one of its listed
    // starred messages opens the reader at that exact record (`recordId`).
    const group = (starredView ? starred.rows : bucket ? sectionPages(bucket).groups : standard.groups).find(
      (row) => row.key === id,
    );
    if (!group) return;
    // Choosing marks read at once, before the reader loads (a chat: its whole conversation).
    reads.choose(chosenOf(group, bucket));
    originId.current = group.key;
    (starredView ? starred : view).remember(id);
    // Under Unread the chosen group stays on page 1, read, until an explicit list read; each bucket holds its own.
    if (!starredView) (mode === 'prioritized' ? sectionPages(bucket ?? 'attention') : standard).hold(id);
    openReader(group, recordId ?? group.targetId, mode === 'prioritized' ? (bucket ?? 'attention') : null);
  };
  /** Opens a listed conversation's record in the reader, beside the list it was chosen in. */
  const openReader = (group: InboxConversationRow, recordId: string, bucket: string | null): void => {
    // The address keeps the choice's own parameters (`only`, `source`, `account`), never `source=all`.
    const next = new URLSearchParams(params);
    for (const key of ['source', 'account', 'only']) next.delete(key);
    for (const [key, value] of Object.entries(inboxChoiceToParams(choice))) next.set(key, value);
    next.set('record', recordId);
    next.set('group', JSON.stringify(group.conversation));
    next.delete('context');
    // From the composer's address the reader opens at the list's own (the app's compose guard closes the composer).
    next.delete('draft');
    if (groupedView) next.set('mode', mode);
    if (bucket) next.set('bucket', bucket);
    navigateDrilldown({ pathname: INBOX_VIEW_PATHS[pageView], search: `?${next.toString()}` });
  };
  /** A done row opens its conversation like any row: chosen (so read), at its newest done message (add-inbox-priorities 6.4). */
  const selectDone = (groupId: string, group: InboxConversationRow): void => {
    const id = doneRowKey(group.key);
    reads.choose({ ...chosenOf(group), key: id });
    // Under Unread the chosen done row stays in its done list, read, as a chosen waiting row does.
    priorityDone.hold(groupId, group.key);
    originId.current = id;
    openReader(group, group.targetId, DONE_BUCKET);
  };
  // A Drafts or Sent row opens without a read choice: a local draft in its composer, a held message in the reader
  // under its view (a mail draft read-only, a sent message in its conversation or thread).
  const openOutbox = (row: OutboxEntry): void => {
    const next = choiceParams(choice, pageView, mode);
    if (row.kind === 'email-draft' && row.draftId) {
      next.set('resume', row.draftId);
      originId.current = row.id;
      outbox.remember(row.id);
      navigateDrilldown({ pathname: '/inbox/compose', search: `?${next.toString()}` });
      return;
    }
    if (row.kind === 'local-draft' && row.draftId) next.set('draft', row.draftId);
    else if (row.recordId && row.conversation) {
      next.set('record', row.recordId);
      next.set('group', JSON.stringify(row.conversation));
    } else return;
    originId.current = row.id;
    outbox.remember(row.id);
    navigateDrilldown({ search: `?${next.toString()}` });
  };
  const closeReader = (): void => {
    const next = new URLSearchParams(params);
    clearEarlierTeamsInboxLink(next);
    next.delete('draft');
    next.delete('record');
    next.delete('group');
    next.delete('context');
    next.delete('bucket');
    if (navigationHistory && previous?.screenKey === 'inbox' && matchingPredecessor) {
      navigationHistory.go(-1);
      return;
    }
    // The list keeps the mode the reader stood beside: an older message link has none and reads in Standard, while a
    // list address without one means Prioritized.
    if (groupedView) next.set('mode', mode);
    setParams(next);
  };

  // The composer finished (closed, sent or its grant declined): back to the Inbox screen it opened from, else the list.
  const closeComposer = (): void => {
    if (
      navigationHistory &&
      previous?.screenKey.startsWith('inbox') &&
      !previous.screenKey.startsWith('inbox-compose')
    ) {
      // Another view's page mounts afresh there: it takes focus as it opens (FOCUS_ON_RETURN).
      visitStore.set(previous.id, FOCUS_ON_RETURN, true);
      navigationHistory.go(-1);
      return;
    }
    const search = setInboxFilterParams(choiceParams(choice, pageView, mode), filters).toString();
    navigateDrilldown({ pathname: INBOX_VIEW_PATHS[pageView], search: search ? `?${search}` : '' }, { replace: true });
  };

  const selectTarget = (id: string, context: boolean): void => {
    if (!matchingTarget) return;
    const next = new URLSearchParams(params);
    next.set('record', id);
    next.set('group', JSON.stringify(matchingTarget.conversation));
    if (matchingTarget.scope.bucket) next.set('bucket', matchingTarget.scope.bucket);
    if (context) next.set('context', '1');
    else {
      // Previous/Next moves to a qualifying message: it is chosen, so it is read at once. Context never is, nor
      // a draft or sent message.
      if (!outboxView) reads.mark(id, true);
      next.delete('context');
    }
    setParams(next);
  };
  const onDisplayed = (id: string): void => {
    if (id === selectedRecord) setDisplayed({ opening: location.key, id });
  };

  // ─── Prioritized rows: Why, the sender's setting and the quick actions (prioritized-attention-by-turn D10) ───
  // A write from a row re-reads each section at its shown page (never from page 1). A toast's Undo runs after later
  // renders, so it reaches the sections and their rows through refs.
  const rereadPrioritized = (): void => {
    attention.reread();
    caughtUp.reread();
    mutedView.reread();
  };
  const rereadRef = useRef(rereadPrioritized);
  rereadRef.current = rereadPrioritized;
  const windowFor = (bucket: AttentionBucket, groupId?: string) =>
    (bucket === 'attention' && groupId ? priorityWindows.windowOf(groupId) : undefined) ?? sectionPages(bucket);
  const sectionsNow = useRef(windowFor);
  sectionsNow.current = windowFor;
  const sectionLists: Record<AttentionBucket, typeof listRef> = {
    attention: listRef,
    'caught-up': caughtUpRef,
    muted: mutedRef,
  };
  /** Records the check for a row's section as it is now, after the write. */
  const checkAfterWrite = (key: string, bucket: AttentionBucket, notice: AfterWrite['notice'] = null): void => {
    const section = sectionsNow.current(bucket);
    const group = section.groups.find((value) => value.key === key);
    if (!group) return;
    const groupId = group.priorityGroup?.id;
    const hook = sectionsNow.current(bucket, groupId);
    const check: AfterWrite = {
      groupId,
      conversation: group.conversation,
      targetId: group.targetId,
      key,
      bucket,
      page: hook.pages.index,
      rows: hook.pages.rows,
      position: Math.max(
        0,
        section.rows.findIndex((row) => row.id === key),
      ),
      notice,
    };
    setAfterWrites((list) => [...list.filter((c) => c.key !== key || c.bucket !== bucket), check]);
  };
  // The open card's row, as the list shows it: a Prioritized section's, else the open view's.
  const cardRow: InspectionItem | undefined = !senderCardOpen
    ? undefined
    : senderCardOpen.bucket
      ? shownSectionRows(senderCardOpen.bucket, sectionPages(senderCardOpen.bucket).rows).find(
          (row) => row.id === senderCardOpen.key,
        )
      : (starredView
          ? starredRows
          : outboxView
            ? outbox.rows.map(outboxItem)
            : mode === 'standard' && groupedView
              ? view.rows
              : []
        ).find((row) => row.id === senderCardOpen.key);
  const cardIds = cardRow ? cardContactIds(cardRow) : [];
  // The one Contact the open card may set; empty for a header-only card.
  const cardContactId = cardIds.length === 1 ? cardIds[0]! : '';
  // The Contact's choice, read as Contact details reads it (getContact), once per opened card and only then.
  const [cardContact, setCardContact] = useState<{
    id: string;
    detail: ContactDetail | null;
    attention: ContactAttention | null;
    error: string | null;
  } | null>(null);
  const [contactReads, setContactReads] = useState(0);
  useEffect(() => {
    if (!cardContactId) return;
    let live = true;
    void brief()
      .getContact(cardContactId)
      .then(
        (detail) => {
          if (!live) return;
          const one = detail?.attention ?? null;
          setCardContact({
            id: cardContactId,
            detail,
            attention: one,
            error: one ? null : 'Attention preference unavailable.',
          });
        },
        (error: unknown) => {
          if (live) setCardContact({ id: cardContactId, detail: null, attention: null, error: messageOf(error) });
        },
      );
    // A late answer for a card that closed or changed fills nothing.
    return () => {
      live = false;
    };
  }, [cardContactId, contactReads]);
  const shownContact = cardContactId && cardContact?.id === cardContactId ? cardContact : null;
  /** A sender Undo: the previous override, or its absence. */
  const restoreSender = (
    contactId: string,
    previous: AttentionLevel | null,
    back: { key: string; bucket: AttentionBucket; conversation: InboxConversationRef; targetId: string } | null,
  ): void => {
    setRowError(null);
    void brief()
      .setContactAttention(contactId, previous)
      .then(
        () => {
          setContactReads((n) => n + 1);
          rereadRef.current();
          if (back) void bringBackRef.current(back.key, back.bucket, back.conversation, back.targetId);
        },
        (error: unknown) =>
          setRowError({
            message: `Could not undo the change. ${messageOf(error)}`,
            retry: () => restoreSender(contactId, previous, back),
          }),
      );
  };
  /**
   * A save or Reset in the sender card: the one Contact choice (Contact details and Attention rules save the same). The
   * Contact is read again for the card. In Prioritized the sections re-read in place, and the next read of the same page
   * of the row's section decides whether the card stays open or the row left with a notice and Undo; a refused page
   * keeps the card, with no notice, and offers Refresh this page. Outside Prioritized the list re-reads and no row moves.
   */
  const saveSender = async (level: AttentionLevel | null): Promise<void> => {
    const at = senderCardOpen;
    if (!at || !cardRow || !cardContactId) return;
    const contactId = cardContactId,
      name = senderTriggerName(cardRow) ?? 'This sender',
      current = shownContact?.attention ?? null,
      bucket = at.bucket,
      group = bucket ? sectionPages(bucket).groups.find((value) => value.key === at.key) : undefined;
    const back =
      bucket && group ? { key: at.key, bucket, conversation: group.conversation, targetId: group.targetId } : null;
    const previous = current?.explicit ? current.level : null;
    await brief().setContactAttention(contactId, level);
    let next: ContactAttention | null = null;
    try {
      next = (await brief().getContact(contactId))?.attention ?? null;
      setCardContact((shown) => (shown?.id === contactId ? { ...shown, attention: next, error: null } : shown));
    } catch {
      setContactReads((n) => n + 1);
    }
    if (!bucket) {
      if (mode === 'standard' && groupedView) standard.reread();
      return;
    }
    const label = ATTENTION_LABELS[level ?? next?.level ?? current?.inherited.level ?? 'priorities'];
    // The rows and page after the write: a read that landed during it is already the "before" state.
    checkAfterWrite(at.key, bucket, {
      message: `${name} set to ${label}`,
      undo: () => restoreSender(contactId, previous, back),
    });
    rereadRef.current();
  };
  /**
   * The focused row or card left: the focus moves to the row now in its place, else to the section's list. A list of
   * the section that holds the focus is the row controls' fallback (`useListFocusOnRemoval`), which can run first on a
   * slow machine: the row in the removed row's place still takes the focus then.
   */
  const focusPlace = (bucket: AttentionBucket, position: number): void => {
    const active = document.activeElement;
    const list = sectionLists[bucket].current;
    const fallback = active instanceof HTMLOListElement && !!list?.contains(active);
    if (active && active !== document.body && active.isConnected && !fallback) return;
    // Each entry's row sits in its own box (`li > .brief-inbox__item`), below a group's subheader when it has one. The
    // done rows of an open done list are not the section's rows.
    const rowsShown = list
      ? [
          ...list.querySelectorAll<HTMLElement>(
            ':scope > li > .brief-inbox__item:not([data-done-row]) > [data-testid="inbox-row"]',
          ),
        ]
      : [];
    (rowsShown[Math.min(position, rowsShown.length - 1)] ?? list)?.focus();
  };
  useEffect(() => {
    if (!focusRequest) return;
    setFocusRequest(null);
    focusPlace(focusRequest.bucket, focusRequest.position);
  }, [focusRequest]);
  /** The row left its section: its card closes, a save's notice shows, and the focus moves on. */
  const rowLeft = (check: AfterWrite): void => {
    setSenderCardOpen((open) => (open?.key === check.key && open.bucket === check.bucket ? null : open));
    if (check.notice) showToast({ message: check.notice.message, action: { label: 'Undo', run: check.notice.undo } });
  };
  const sectionTarget = (bucket: AttentionBucket, conversation: InboxConversationRef, targetId: string) =>
    brief().resolveInboxConversationTarget({
      scope: { ...scope, mode: 'prioritized', bucket },
      recordId: targetId,
      conversation,
      // With context, a target that no longer qualifies still resolves while the conversation holds another message
      // in the section; null means the conversation has none left there.
      context: true,
    });
  /**
   * A page refused after the write (a later page's cursor from an earlier generation): the row's own target decides.
   * Gone from the section: the row is held out of the shown page, its card closes, the notice shows and the focus
   * moves on. Still there: the row and its card stay, with no notice. Refresh this page stays a hint for the rest.
   */
  const settling = useRef(new WeakSet<AfterWrite>());
  const settleByTarget = async (check: AfterWrite): Promise<void> => {
    if (settling.current.has(check)) return;
    settling.current.add(check);
    let target: Awaited<ReturnType<typeof sectionTarget>>;
    try {
      target = await sectionTarget(check.bucket, check.conversation, check.targetId);
    } catch {
      return;
    }
    const rows = sectionsNow.current(check.bucket, check.groupId).pages.rows;
    if (target) {
      // Still in its section: its facts as they are now replace the page's, so the reason names what decides now.
      const facts = target.attention;
      if (facts)
        setFreshFacts((list) => [
          ...list.filter((value) => value.key !== check.key || value.bucket !== check.bucket),
          { key: check.key, bucket: check.bucket, groupId: check.groupId, rows, attention: facts },
        ]);
      return;
    }
    setHeldOut((list) => [
      ...list.filter((held) => held.key !== check.key || held.bucket !== check.bucket),
      { key: check.key, bucket: check.bucket, groupId: check.groupId, rows },
    ]);
    rowLeft(check);
    setFocusRequest({ bucket: check.bucket, position: check.position });
  };
  /** Undo on a page that cannot be re-read: the held-out row returns in place once its target is in its section again. */
  const bringBack = async (
    key: string,
    bucket: AttentionBucket,
    conversation: InboxConversationRef,
    targetId: string,
  ): Promise<void> => {
    try {
      if (!(await sectionTarget(bucket, conversation, targetId))) return;
    } catch {
      return;
    }
    setHeldOut((list) => list.filter((held) => held.key !== key || held.bucket !== bucket));
  };
  const bringBackRef = useRef(bringBack);
  bringBackRef.current = bringBack;
  // A new read of a section's page shows the truth again: its held-out rows and kept rows' facts go.
  useEffect(() => {
    const current = <T extends HeldOut>(list: readonly T[]): readonly T[] => {
      const kept = list.filter((value) => windowFor(value.bucket, value.groupId).pages.rows === value.rows);
      return kept.length === list.length ? list : kept;
    };
    setHeldOut(current);
    setFreshFacts(current);
  }, [priorityWindows.windows, attention.pages.rows, caughtUp.pages.rows, mutedView.pages.rows]);
  useEffect(() => {
    if (!afterWrites.length) return;
    const settled: AfterWrite[] = [];
    for (const check of afterWrites) {
      const hook = windowFor(check.bucket, check.groupId);
      if (hook.pages.index !== check.page) {
        settled.push(check);
        continue;
      }
      // A refused or stale page keeps its rows: the row's own target decides (settleByTarget).
      if (hook.rowsStale) {
        settled.push(check);
        void settleByTarget(check);
        continue;
      }
      if (hook.pages.rows === check.rows || hook.pages.loading || !hook.pages.loaded) continue;
      settled.push(check);
      if (hook.pages.rows.some((group) => group.key === check.key)) continue;
      rowLeft(check);
      setFocusRequest({ bucket: check.bucket, position: check.position });
    }
    if (settled.length) setAfterWrites((list) => list.filter((check) => !settled.includes(check)));
  }, [
    afterWrites,
    priorityWindows.windows,
    attention.pages.rows,
    attention.pages.loading,
    attention.rowsStale,
    caughtUp.pages.rows,
    caughtUp.pages.loading,
    caughtUp.rowsStale,
    mutedView.pages.rows,
    mutedView.pages.loading,
    mutedView.rowsStale,
  ]);
  // A change of view, scope or mode closes the card (spec "Opening and closing").
  useEffect(() => {
    setSenderCardOpen(null);
  }, [listScope]);
  // The card's row left the list (a re-read, a page change, a move): the card closes, and focus that was in it moves to
  // the list. Declared after the write checks, so their focus on the next row comes first.
  const cardRowShown = !!cardRow;
  useEffect(() => {
    if (
      !senderCardOpen ||
      cardRowShown ||
      afterWrites.some((check) => check.key === senderCardOpen.key) ||
      focusRequest
    )
      return;
    setSenderCardOpen(null);
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    (senderCardOpen.bucket ? sectionLists[senderCardOpen.bucket].current : listRef.current)?.focus();
  }, [senderCardOpen, cardRowShown, afterWrites, focusRequest]);
  // One write per conversation and action at a time: a double click is one write.
  const doneRunning = useRef(new Set<string>());
  // A Done and its Undo move the done counts at once, also when main's change announcement comes later.
  const refreshDone = useRef(priorityDone.refresh);
  refreshDone.current = priorityDone.refresh;
  // Every Undo of a Done (the toast's and a done row's) lets a held done row of that conversation go.
  const releaseDone = useRef(priorityDone.release);
  releaseDone.current = priorityDone.release;
  /**
   * Done for now (`undo` false) and its Undo: a local mark through the newest message the row showed, never a read, a
   * star or a provider request. Undo asks main to take back the last Done (add-inbox-priorities D8), so an earlier
   * Done keeps its own value and time.
   */
  const setDone = (
    key: string,
    conversation: InboxConversationRef,
    targetId: string,
    through: number,
    undo: boolean,
    /** What the failure's Retry runs; by default this same write. */
    retry?: () => void,
  ): void => {
    const id = JSON.stringify(conversation);
    if (doneRunning.current.has(id)) return;
    doneRunning.current.add(id);
    setRowError(null);
    const write: Promise<unknown> = undo
      ? brief().undoConversationDone(conversation)
      : brief().setConversationDone({ conversation, through });
    void write
      .then(
        () => {
          if (!undo) setSenderCardOpen((open) => (open?.key === key && open.bucket === 'attention' ? null : open));
          // Under Unread a row the user opened is held; a done row leaves, so its hold goes before the re-read.
          if (!undo) sectionsNow.current('attention').releaseKey(key);
          if (!undo) checkAfterWrite(key, 'attention');
          if (undo) releaseDone.current(key);
          rereadRef.current();
          refreshDone.current();
          // Undo on a page that cannot be re-read: the row returns in place once it waits again.
          if (undo) void bringBackRef.current(key, 'attention', conversation, targetId);
          // The done row leaves every section (it counts as done in its group), so the notice names Done, not a move.
          if (!undo)
            showToast({
              message: 'Conversation marked done',
              action: { label: 'Undo', run: () => setDone(key, conversation, targetId, through, true) },
            });
        },
        (error: unknown) =>
          setRowError({
            message: `${undo ? 'Could not undo Done for now.' : 'Could not mark this conversation done.'} ${messageOf(error)}`,
            retry: retry ?? (() => setDone(key, conversation, targetId, through, undo)),
          }),
      )
      .finally(() => doneRunning.current.delete(id));
  };
  /** Mute conversation: an explicit Never for this conversation only; the sender's setting is unchanged. */
  const muteConversation = (key: string, bucket: AttentionBucket, conversation: InboxConversationRef): void => {
    const id = `mute:${JSON.stringify(conversation)}`;
    if (doneRunning.current.has(id)) return;
    doneRunning.current.add(id);
    setRowError(null);
    setSenderCardOpen((open) => (open?.key === key ? null : open));
    void brief()
      .setConversationAttention({ conversation, level: 'never' })
      .then(
        () => {
          // A muted row leaves its section, also a row held under Unread.
          sectionsNow.current(bucket).releaseKey(key);
          checkAfterWrite(key, bucket);
          rereadRef.current();
        },
        (error: unknown) =>
          setRowError({
            message: `Could not mute this conversation. ${messageOf(error)}`,
            retry: () => muteConversation(key, bucket, conversation),
          }),
      )
      .finally(() => doneRunning.current.delete(id));
  };
  /**
   * Where a row's conversation lives, for its sender card's header: the account, then the channel or conversation the
   * row does not lead with, then `extra` (where a star is set). Null when nothing is known.
   */
  const cardPlace = (row: InspectionItem, extra: readonly string[] = []): string | null => {
    const who = row.who;
    const conversation =
      who?.kind === 'group'
        ? who.name
        : row.label && row.label !== who?.name && row.label !== row.from
          ? row.label
          : null;
    const parts = [accountLabels.get(row.accountId ?? '') ?? null, conversation, ...extra].filter(
      (part): part is string => !!part,
    );
    return parts.length ? parts.join(' · ') : null;
  };
  /** A row's sender trigger and card (D4), or nothing on a row that names no sender. One card is open at a time. */
  const senderCardFor = (
    row: InspectionItem,
    bucket: AttentionBucket | null,
    place: string | null,
  ): InboxSenderCardSlot | undefined => {
    const name = senderTriggerName(row);
    if (!name) return undefined;
    const contacts = senderProfileContacts(row);
    const open = senderCardOpen?.key === row.id && senderCardOpen.bucket === bucket;
    return {
      open,
      onOpenChange: (next) =>
        setSenderCardOpen((current) =>
          next ? { key: row.id, bucket } : current?.key === row.id && current.bucket === bucket ? null : current,
        ),
      card: open ? (
        <InboxSenderCard
          source={row.source}
          place={place}
          contact={shownContact?.attention ?? null}
          contactName={name}
          contacts={contacts}
          identity={row.who?.kind === 'person' ? (row.who.identity ?? undefined) : undefined}
          loadedProfile={
            contacts.length === 1 && cardContactId === contacts[0]?.id ? { detail: shownContact?.detail } : undefined
          }
          contactError={shownContact?.error}
          priorities={row.attention?.priorities}
          onSave={(level) => saveSender(level)}
          onReset={() => saveSender(null)}
        />
      ) : null,
    };
  };
  const openRowContact = (id: string, row: InspectionItem) =>
    navigateDrilldown(`/contact/${encodeURIComponent(id)}`, { state: contactVisit(row) });
  const rowContactAction = (row: InspectionItem) => {
    const ids = row.attention?.sender?.contactIds;
    const who = row.who;
    const shown = who?.kind === 'group' ? who.senderContact?.id : who?.to ? undefined : who?.contact?.id;
    const id = ids?.length ? (ids.length === 1 ? ids[0] : undefined) : shown;
    return id ? () => openRowContact(id, row) : undefined;
  };
  /**
   * A row of a Prioritized section, with its sender card and quick actions. As in every Inbox list, the `li` is the
   * entry and `div.brief-inbox__item` is the row's own positioned box; in grouped Needs your attention the group's
   * subheader (`priorityGroup`, on a group's first row) stands above that box in the same `li` (add-inbox-priorities
   * D11), so the list counts conversations only and the row's parts and hover rules never reach the band.
   */
  const prioritizedItem = (
    bucket: AttentionBucket,
    row: InspectionItem,
    priorityGroup: InboxPriorityGroup | null = null,
  ): JSX.Element => {
    const group = sectionPages(bucket).groups.find((value) => value.key === row.id);
    const selected = rowSelected(group, bucket);
    const unreadNow = reads.groupUnread(readKey(row.id, bucket)) ?? row.unread === true;
    const item = (
      <InboxRow
        row={row}
        prioritySummary={bucket === 'attention' ? attention.summaries.get(group?.representative.id ?? '') : undefined}
        selected={selected}
        unread={unreadNow}
        messageCount={sectionCounts[bucket].get(row.id)}
        readAction={rowReadAction(row.id, bucket, unreadNow)}
        star={rowStar(row.id)}
        onSelect={() => selectRecord(row.id, bucket)}
        cards={personCards}
        className={recordRowClass({ selected }, 'brief-inbox__row')}
        senderCard={senderCardFor(row, bucket, cardPlace(row))}
        onOpenContact={rowContactAction(row)}
        attentionActions={
          group
            ? {
                done:
                  bucket === 'attention'
                    ? () =>
                        setDone(
                          row.id,
                          group.conversation,
                          group.targetId,
                          group.representative.timestamp ?? NO_TIME,
                          false,
                        )
                    : undefined,
                mute: () => muteConversation(row.id, bucket, group.conversation),
              }
            : undefined
        }
      />
    );
    return (
      <li key={row.id}>
        {/* The group's subheader stands above the row's box, never in it (D11); without one the box keeps its place. */}
        {priorityGroup ? <InboxPriorityGroupHeader group={priorityGroup} /> : null}
        <div data-row-id={row.id} className="brief-inbox__item">
          {item}
        </div>
      </li>
    );
  };

  // ─── Done counts and done rows (add-inbox-priorities 6.4) ───
  const donePrefix = useId();
  /** The id of a shown done row's entry, for its group's button's `aria-controls`. */
  const doneEntryId = (groupId: string, index: number): string =>
    `${donePrefix}done-${priorityDone.groups.findIndex(({ group }) => group.id === groupId)}-${index}`;
  /** A group's done toggle at its subheader's end, or nothing when N is 0. */
  const doneButton = (groupId: string): JSX.Element | null => {
    const count = priorityDone.countOf(groupId);
    if (!count) return null;
    const expanded = priorityDone.isOpen(groupId);
    const shown = expanded ? priorityDone.rowsOf(groupId) : [];
    return (
      <InboxPriorityDoneButton
        count={count}
        expanded={expanded}
        groupId={groupId}
        controls={shown.length ? shown.map((_, index) => doneEntryId(groupId, index)).join(' ') : undefined}
        onToggle={() => priorityDone.toggle(groupId)}
      />
    );
  };
  /** The group's done toggle in the list, when it shows. */
  const doneButtonNode = (groupId: string): HTMLElement | undefined =>
    [...(listRef.current?.querySelectorAll<HTMLElement>('[data-testid="inbox-priority-done"]') ?? [])].find(
      (node) => node.dataset.doneGroup === groupId,
    );
  /** Takes back a done row's last Done; the focus then moves to the next done row (see the effect below). */
  const undoFromDoneList = (groupId: string, group: InboxConversationRow, position: number): void => {
    setDoneFocus({ groupId, key: group.key, position });
    // A failure line from an earlier read must not stand for this undo's re-read.
    priorityDone.clearFailure(groupId);
    // Its Retry comes back here, so a second try moves the focus as the first does.
    setDone(group.key, group.conversation, group.targetId, NO_TIME, true, () =>
      undoFromDoneList(groupId, group, position),
    );
  };
  /**
   * A shown done row: the one row shape of every Inbox list (`li > div.brief-inbox__item[data-row-id]`), marked done,
   * with the control that takes back its last Done in the place of the Done button. It opens like any row.
   */
  const doneItem = (groupId: string, group: InboxConversationRow, index: number): JSX.Element => {
    const id = doneRowKey(group.key);
    const row: InspectionItem = { ...group.representative, id, unread: group.unreadCount > 0 };
    const selected = bucketParam === DONE_BUCKET && rowSelected(group, DONE_BUCKET);
    return (
      <li key={`done:${groupId}:${group.key}`} id={doneEntryId(groupId, index)} data-done-group={groupId}>
        <div data-row-id={id} data-done-row="" className="brief-inbox__item">
          <InboxRow
            row={row}
            selected={selected}
            unread={reads.groupUnread(id) ?? row.unread === true}
            messageCount={group.messageCount}
            star={{
              conversation: group.conversation,
              origins: group.stars,
              starred: group.starred,
              hiddenOrigins: group.hiddenStars,
            }}
            onSelect={() => selectDone(groupId, group)}
            cards={personCards}
            className={recordRowClass({ selected }, 'brief-inbox__row inbox-row--done')}
            doneMark={{ onUndo: () => undoFromDoneList(groupId, group, index) }}
          />
        </div>
      </li>
    );
  };
  /**
   * A group's done rows while its list shows, under its heading. A failed read says so there, with Retry (the
   * rows a re-read could not replace stay above it).
   */
  const doneItems = (groupId: string): JSX.Element[] =>
    priorityDone.isOpen(groupId)
      ? [
          ...priorityDone.rowsOf(groupId).map((group, index) => doneItem(groupId, group, index)),
          ...(priorityDone.errorOf(groupId)
            ? [
                <li key={`done-error:${groupId}`} data-done-group={groupId}>
                  <p role="alert" className="brief-inbox__guidance" data-testid="inbox-done-error">
                    Could not load done conversations.{' '}
                    <Button
                      type="button"
                      // Not `disabled`: a focused Retry keeps the focus while a read runs; it then sends nothing.
                      aria-disabled={priorityDone.readingOf(groupId) || undefined}
                      onClick={() => {
                        if (priorityDone.readingOf(groupId)) return;
                        // The line can leave once the read lands; the group's button stays, expanded.
                        doneButtonNode(groupId)?.focus();
                        priorityDone.retry(groupId);
                      }}
                    >
                      Retry
                    </Button>
                  </p>
                </li>,
              ]
            : []),
        ]
      : [];
  /**
   * Keep the counted group's toggle mounted as the list opens, closes, or loses its last waiting row.
   * Expanded done rows immediately follow the toggle, before any waiting rows.
   */
  const attentionItems = (): JSX.Element[] => {
    const headings = [...priorityWindows.headings];
    for (const { group, rank } of priorityDone.groups) {
      if (!headings.some((h) => h.group.id === group.id)) headings.push({ group, rank, count: 0, unreadCount: 0 });
    }
    headings.sort((a, b) => (priorityDone.rankOf(a.group.id) ?? a.rank) - (priorityDone.rankOf(b.group.id) ?? b.rank));
    return headings.flatMap(({ group, count, unreadCount }) => {
      const page = priorityWindows.windowOf(group.id);
      const title = 'text' in group ? group.text : 'Always';
      const rows = shownSectionRows(
        'attention',
        prioritized.rows.filter((row) => row.priorityGroup?.id === group.id),
      );
      const items = [
        <li key={`group:${group.id}`} data-done-group={group.id}>
          <InboxPriorityGroupHeader group={group} unreadCount={unreadCount} trailing={doneButton(group.id)} />
        </li>,
      ];
      items.push(...doneItems(group.id), ...rows.map((row) => prioritizedItem('attention', row)));
      if (page?.pages.error || page?.rowsStale)
        items.push(
          <li key={`retry:${group.id}`} role="status">
            {page.error || 'Refresh this group.'} <Button onClick={() => page.pages.retry()}>Retry</Button>
          </li>,
        );
      if (page && (page.pages.hasNext || page.pages.hasPrevious))
        items.push(
          <li key={`pager:${group.id}`}>
            <InboxPager
              index={page.pages.index}
              pageSize={INBOX_PAGE_SIZE}
              rowCount={rows.length}
              total={count}
              hasPrevious={page.pages.hasPrevious}
              hasNext={page.pages.hasNext}
              loading={page.pages.loading}
              onPrevious={page.pages.previous}
              onNext={page.pages.next}
              label={title}
              noun="conversations"
            />
          </li>,
        );
      return items;
    });
  };
  // After a Done is taken back from a done list, the row leaves that list on the next read: the focus goes to the next
  // done row, else to the group's done toggle while it shows, else to the list. Focus the user moved stays.
  useEffect(() => {
    if (!doneFocus) return;
    // A failed undo keeps the row, and a failed re-read cannot show that it left: nothing moves the focus later.
    if (rowError || priorityDone.errorOf(doneFocus.groupId)) {
      setDoneFocus(null);
      return;
    }
    const { groupId, key, position } = doneFocus;
    if (
      priorityDone.isOpen(groupId) &&
      (!priorityDone.loadedOf(groupId) || priorityDone.rowsOf(groupId).some((row) => row.key === key))
    )
      return;
    setDoneFocus(null);
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    const list = listRef.current;
    if (!list) return;
    const inGroup = (node: HTMLElement): boolean =>
      node.closest<HTMLElement>('[data-done-group]')?.dataset.doneGroup === groupId;
    const next = [
      ...list.querySelectorAll<HTMLElement>(':scope > li > [data-done-row] > [data-testid="inbox-row"]'),
    ].filter(inGroup)[position];
    (next ?? doneButtonNode(groupId) ?? list).focus();
  });

  // A source that cannot be an Inbox choice opens in Content, the address's record if it names one
  // (inbox-filters "A non-Inbox source in an Inbox address opens Content"); the choice hook leaves it alone.
  const contentSource = inboxAddressContentSource(params);
  if (contentSource)
    return (
      <Navigate
        replace
        to={
          recordParam && validRecord ? contentHref(recordParam) : `/content?source=${encodeURIComponent(contentSource)}`
        }
      />
    );

  return (
    <main className={`brief-inbox${openedParam ? ' brief-inbox--reading' : ''}`} data-testid="inbox-page">
      <div className={`brief-inbox__workspace${readerExpanded ? ' brief-inbox__workspace--expanded' : ''}`}>
        <section className="brief-inbox__list-pane" aria-label="Inbox items">
          <Tabs value={mode} onValueChange={(value) => setMode(value as InboxMode)} className="brief-inbox__list-head">
            <InboxListTitle view={pageView} headingRef={listHeading} />
            <div
              className="brief-inbox__toolbar"
              data-testid="inbox-toolbar"
              data-filtered={activeFilters > 0 || undefined}
            >
              <div className="brief-inbox__toolbar-mode">
                {FILTERED_VIEWS.has(pageView) ? null : (
                  <TabsList aria-label="Inbox view" className="brief-inbox__view">
                    <TabsTrigger value="prioritized" className="brief-inbox__view-tab">
                      Prioritized
                    </TabsTrigger>
                    <TabsTrigger value="standard" className="brief-inbox__view-tab">
                      Standard
                    </TabsTrigger>
                  </TabsList>
                )}
              </div>
              <CheckStatus
                rows={checkRows}
                repair={repair}
                accounts={menuAccounts.map((account) => account.accountId)}
                stale={list.syncStatuses.stale}
                loaded={list.syncStatuses.loaded !== false}
                choiceLabel={choiceLabel}
                narrowedLabel={choice.kind === 'all' ? null : inboxChoiceShortLabel(choice, menuAccounts)}
                onRefresh={() => {
                  list.reload();
                  if (threadsView) setThreadRefreshes((value) => value + 1);
                  else if (starredView) starred.refresh({ fromStart: true });
                  else if (outboxView) outbox.refresh({ fromStart: true });
                  else if (mode === 'prioritized') prioritized.reload();
                  else standard.reload();
                }}
              >
                {({ close, dismissForNavigation, status, providerStatus, menuContainer, menuProps }) => (
                  <>
                    <InboxSourceMenu
                      choice={choice}
                      view={pageView}
                      accounts={menuAccounts}
                      count={(option) => (choiceLoaded ? counts.sum(option, VIEW_UNIT[pageView]) : null)}
                      countsUnavailable={counts.error}
                      onChoose={(option) => {
                        close();
                        chooseAndNavigate(option);
                      }}
                      status={status}
                      coverage={coverage}
                      providerStatus={providerStatus}
                      menuContainer={menuContainer}
                      menuProps={menuProps}
                    />
                    <InboxViewMenu
                      view={pageView}
                      count={(key) => (choiceLoaded ? counts.sum(choice, key) : null)}
                      onNavigate={dismissForNavigation}
                      menuContainer={menuContainer}
                      menuProps={menuProps('views')}
                    />
                  </>
                )}
              </CheckStatus>
              <div className="brief-inbox__toolbar-trailing">
                {/* An icon button (refine-dock-citations-and-inbox-controls D4): the count of active filters stays
                    beside the icon, and the name says it. */}
                <IconButton
                  variant="ghost"
                  size="compact"
                  className="brief-inbox__filters-toggle"
                  label={activeFilters ? `Filters, ${activeFilters} active` : 'Filters'}
                  title={activeFilters ? `Filters, ${activeFilters} active` : 'Filters'}
                  aria-expanded={filtersRowShown}
                  aria-controls="inbox-filters-row"
                  data-testid="inbox-filters-toggle"
                  onClick={() => setFiltersRowShown(!filtersRowShown)}
                >
                  <Icon name="filter_list" size={18} />
                  {activeFilters ? (
                    <span className="brief-inbox__filters-count" aria-hidden="true">
                      {activeFilters}
                    </span>
                  ) : null}
                </IconButton>
                {sortedView ? <InboxSortMenu view={sortedView} sort={savedSort} onChoose={setSort} /> : null}
              </div>
            </div>
            {filtersRowShown ? (
              <InboxFiltersRow
                onClear={clearFilters}
                active={activeFilters > 0}
                // Unread and Starred (move-unread-starred-to-filters D3). They show no count
                // (refine-dock-citations-and-inbox-controls D4): Sources and the sidebar hold the counts.
                unread={filterToggles ? { on: unreadOn, onToggle: () => toggleFilter('unread') } : undefined}
                starred={filterToggles ? { on: starredView, onToggle: () => toggleFilter('starred') } : undefined}
                // While Starred is on, People and Attachments stay in place, unavailable, and Starred cleared them.
                people={
                  peopleView
                    ? {
                        ...(contactId ? { contactId } : {}),
                        favorites,
                        name: contact.name,
                        favoritesCount,
                        onChoose: choosePeople,
                        onOpen: () => setFavoritesRead((n) => n + 1),
                      }
                    : starredView
                      ? {
                          favorites: false,
                          name: null,
                          favoritesCount: null,
                          onChoose: () => undefined,
                          unavailableReason: STARRED_UNAVAILABLE,
                        }
                      : undefined
                }
                attachments={
                  peopleView
                    ? { on: withAttachments, onToggle: toggleAttachments }
                    : starredView
                      ? { on: false, onToggle: () => undefined, unavailableReason: STARRED_UNAVAILABLE }
                      : undefined
                }
              >
                {filterToggles ? (
                  <InboxDateRangeFilter defaultRange={defaultRange} range={dateRange} onChoose={setDateRange} />
                ) : null}
              </InboxFiltersRow>
            ) : null}
            <div className="brief-inbox__tabs">
              <InboxListHead
                unread={unreadOn}
                view={pageView}
                mode={mode}
                // The list head names every active filter: the chosen Contact or Favorites, then Attachments, follow the
                // source choice.
                choiceLabel={[
                  choiceLabel,
                  ...(contactId ? [contact.name ?? 'Contact'] : []),
                  ...(favorites ? ['Favorites'] : []),
                  ...(withAttachments ? ['Attachments'] : []),
                  ...(customDateRange ? [inboxDateRangeLabel(dateRange)] : []),
                ].join(' · ')}
                // Prioritized Unread reports the waiting list's scoped total. All has no count subheading.
                conversations={
                  starredView
                    ? (starred.meta?.conversationCount ?? null)
                    : groupedView && (mode === 'standard' || unreadOnly)
                      ? view.total
                      : null
                }
                // Stars a source never reported are unknown, never "none": only this head names them.
                unknownSources={starredView ? starred.meta?.unknownSources : undefined}
                // Unread's Mark all read, for the open choice (a new choice is a new control): offered only while the Unread
                // count under a known choice is above zero. The count and list re-read as its job settles.
                // People and Attachments narrow the list, so Mark all read, which reads the whole source choice, is
                // withheld (D9).
                action={
                  pageView === 'unread' &&
                  mode === 'standard' &&
                  !contactId &&
                  !favorites &&
                  !withAttachments &&
                  !customDateRange ? (
                    <InboxMarkAllRead
                      key={inboxChoiceKey(choice)}
                      choice={choice}
                      disabled={!choiceLoaded || !counts.sum(choice, 'unread')}
                      // Mark all read is an explicit read of the whole list: no Unread row stays held.
                      onStart={() => {
                        standard.release();
                        attention.release();
                        caughtUp.release();
                        mutedView.release();
                      }}
                    />
                  ) : undefined
                }
                // List totals use the same date-bounded reads as the sections and pager.
                messages={
                  !choiceLoaded || !peopleView || listMessageTotal === null
                    ? null
                    : Math.max(0, listMessageTotal + unreadAdjustment)
                }
                // Threads counts the destinations with an unread held reply; a choice with no thread sources has none.
                items={
                  threadsView
                    ? {
                        count:
                          choiceLoaded && chatScopeOfChoice(choice)
                            ? counts.sum(choice, 'threadsWithNewReplies')
                            : null,
                        noun: 'with new replies',
                      }
                    : undefined
                }
              />
              {contactGone && !contactId ? (
                <p role="status" className="brief-inbox__guidance" data-testid="inbox-people-notice">
                  {CONTACT_GONE}
                </p>
              ) : null}
              {/* A quick action, its Undo or a sender Undo failed: the row stays where it was (prioritized-attention-by-turn). */}
              {rowError ? (
                <p role="alert" className="brief-inbox__guidance" data-testid="inbox-row-action-error">
                  {rowError.message}{' '}
                  <Button type="button" onClick={rowError.retry}>
                    Retry
                  </Button>
                </p>
              ) : null}
              {/* A row's read action failed with no reader open: the reader's own alert is not on screen (D7). */}
              {reads.error && !selectedRecord ? (
                <p role="alert" className="brief-inbox__guidance">
                  {reads.error}{' '}
                  <Button type="button" onClick={reads.retry}>
                    Retry read choice
                  </Button>
                </p>
              ) : null}
              {outboxView ? (
                <ScopeTabs
                  label="Drafts and Sent"
                  testId="inbox-outbox-tabs"
                  className="brief-inbox__outbox-tabs"
                  selected={pageView}
                  tabs={(['drafts', 'sent'] as const).map((id) => ({
                    id,
                    label: id === 'drafts' ? 'Drafts' : 'Sent',
                    count: choiceLoaded ? counts.sum(choice, id)?.toLocaleString() : undefined,
                    testId: `outbox-tab-${id}`,
                  }))}
                  // Each tab is its own address, keeping the choice; the reader closes.
                  onSelect={(id) => {
                    const search = choiceParams(choice, id, mode).toString();
                    navigateRoot({ pathname: INBOX_VIEW_PATHS[id], search: search ? `?${search}` : '' });
                  }}
                />
              ) : null}
              <div className="brief-inbox__coverage-wrap">
                {all && coverageReady && scopeAccounts.length === 0 && !(outboxView && outbox.rows.length) ? (
                  <p className="brief-inbox__guidance" role="status">
                    No mail or messages source is connected. Connect one in <Link to="/settings">Settings</Link>.
                  </p>
                ) : null}
                {!all && coverageReady && sourceSummaries.length === 0 ? (
                  <p role="status">No source coverage is available for this selection.</p>
                ) : null}
                {hiddenSource ? <p role="status">Deletion pending; records hidden.</p> : null}
                {sourceSummaries.map((summary) => (
                  <Fragment key={summary.accountId ?? ''}>
                    {!hiddenSource && summary.phase === 'cleanup-pending' ? (
                      <p role="status">{named(summary)}Deletion pending; its records are hidden.</p>
                    ) : null}
                    {summary.cleanupError ? (
                      // The catalog text of the stored code, never the code (make-source-imports-resilient 13.3).
                      <p role="alert">
                        {named(summary)}
                        {sourceFailureText(summary.cleanupError, summary.source)}
                      </p>
                    ) : null}
                  </Fragment>
                ))}
                {list.summariesStale ? (
                  <p role="status">
                    Source coverage or Inbox counts are temporarily unavailable; last successful figures are shown when
                    available.
                  </p>
                ) : null}
                {coverageUnavailable ? (
                  <p role="alert">
                    Source coverage is unavailable. {list.error}{' '}
                    <Button type="button" onClick={list.reload}>
                      Retry
                    </Button>
                  </p>
                ) : null}
                {mode === 'standard' && standard.countsError ? (
                  <p role="alert">
                    Conversation counts are unavailable.{' '}
                    {standard.countsReady ? 'Last successful figures are shown. ' : ''}
                    <Button type="button" onClick={standard.reload}>
                      Retry
                    </Button>
                  </p>
                ) : null}
                {/* Prioritized sections say so in their own section ("Refresh this page"). */}
                {mode === 'standard' && view.rowsStale ? (
                  <p role="status">
                    Source changed.{' '}
                    <Button type="button" onClick={() => view.pages.refresh({ fromStart: true })}>
                      Refresh
                    </Button>{' '}
                    to update this list.
                  </p>
                ) : null}
                {view.error && !coverageUnavailable ? (
                  <p role="alert">
                    {view.error}
                    {view.pages.error ? (
                      <>
                        {' '}
                        <Button
                          type="button"
                          onClick={() => (mode === 'prioritized' ? prioritized.reload() : view.pages.retry())}
                        >
                          Retry
                        </Button>
                      </>
                    ) : null}
                  </p>
                ) : null}
                {!all &&
                !hiddenSource &&
                !sourceSummaries.some((value) => value.enabled && value.phase !== 'cleanup-pending') ? (
                  <p className="brief-inbox__guidance">
                    Connect or reimport this source in <Link to="/settings">Settings</Link> to receive new items.
                    Existing retained Inbox items remain available here.
                  </p>
                ) : null}
              </div>
              <TabsContent value="standard" className="brief-inbox__standard">
                {starredView ? (
                  <>
                    {starred.stale ? (
                      <p role="status">
                        Source changed.{' '}
                        <Button type="button" onClick={() => starred.refresh({ fromStart: true })}>
                          Refresh
                        </Button>{' '}
                        to update this list.
                      </p>
                    ) : null}
                    {starred.error && !coverageUnavailable ? (
                      <p role="alert">
                        Starred conversations are unavailable.{' '}
                        <Button type="button" onClick={starred.retry}>
                          Retry
                        </Button>
                      </p>
                    ) : null}
                    {readyToRead && !starred.loaded && !starred.error ? <p role="status">Loading Starred…</p> : null}
                    {starred.loaded && !starred.error && starred.rows.length === 0 ? (
                      <p className="brief-inbox__empty">
                        {starred.index > 0
                          ? 'The conversations on this page have moved or are no longer starred.'
                          : starredUnread
                            ? 'No unread starred conversations for this selection.'
                            : choice.kind === 'source' && choice.source === 'imessage'
                              ? 'Messages has no stars of its own. Star a conversation from its row, or a message from its toolbar.'
                              : 'No starred conversations for this selection. Star a conversation from its row, or a message from its toolbar.'}
                      </p>
                    ) : null}
                    {starred.loaded ? (
                      <TooltipProvider delayDuration={400} skipDelayDuration={200}>
                        <ol
                          ref={listRef}
                          tabIndex={-1}
                          aria-label={listLabel}
                          className="brief-inbox__list"
                          data-testid="inbox-starred-list"
                          onScroll={(event) => {
                            atTop.current = event.currentTarget.scrollTop < 4;
                          }}
                        >
                          {starred.rows.map((group, index) => {
                            const row = starredRows[index]!;
                            const selected = rowSelected(group);
                            return (
                              <li key={row.id}>
                                <div data-row-id={row.id} className="brief-inbox__item">
                                  <InboxRow
                                    row={row}
                                    selected={selected}
                                    unread={reads.groupUnread(readKey(row.id)) ?? row.unread === true}
                                    readAction={rowReadAction(
                                      row.id,
                                      undefined,
                                      reads.groupUnread(readKey(row.id)) ?? row.unread === true,
                                    )}
                                    messageCount={group.messageCount}
                                    onSelect={() => selectRecord(row.id)}
                                    cards={personCards}
                                    className={recordRowClass({ selected }, 'brief-inbox__row')}
                                    // The card names where the star is set; a source star stands in for the row's Brief
                                    // toggle.
                                    senderCard={senderCardFor(
                                      row,
                                      null,
                                      cardPlace(row, [
                                        ...group.origins.map((origin) => STAR_ORIGIN_LABEL[origin]),
                                        ...(group.notSynced ? ['Not synced'] : []),
                                      ]),
                                    )}
                                    star={{
                                      conversation: group.conversation,
                                      origins: group.origins,
                                      starred: group.starred,
                                      hiddenOrigins: group.hiddenStars,
                                    }}
                                    onOpenContact={rowContactAction(row)}
                                  />
                                  {group.starredMessageCount > 0 ? (
                                    <InboxStarredMessages
                                      conversation={group.conversation}
                                      count={group.starredMessageCount}
                                      onOpen={(recordId) => selectRecord(row.id, undefined, recordId)}
                                    />
                                  ) : null}
                                </div>
                              </li>
                            );
                          })}
                        </ol>
                      </TooltipProvider>
                    ) : null}
                    {starred.loaded ? (
                      <InboxPager
                        index={starred.index}
                        pageSize={INBOX_PAGE_SIZE}
                        rowCount={starred.rows.length}
                        total={starred.meta?.conversationCount ?? null}
                        hasPrevious={starred.hasPrevious}
                        hasNext={starred.hasNext}
                        loading={starred.loading}
                        onPrevious={starred.previous}
                        onNext={starred.next}
                        label={listLabel}
                        noun="conversations"
                      />
                    ) : null}
                  </>
                ) : null}
                {threadsView && !readyToRead ? <p role="status">Loading Inbox…</p> : null}
                {outboxView ? (
                  <>
                    {outbox.stale ? (
                      <p role="status">
                        Source changed.{' '}
                        <Button type="button" onClick={() => outbox.refresh({ fromStart: true })}>
                          Refresh
                        </Button>{' '}
                        to update this list.
                      </p>
                    ) : null}
                    {outbox.error && !coverageUnavailable ? (
                      <p role="alert">
                        {pageView === 'drafts' ? 'Drafts are' : 'Sent messages are'} unavailable.{' '}
                        <Button type="button" onClick={outbox.retry}>
                          Retry
                        </Button>
                      </p>
                    ) : null}
                    {readyToRead && !outbox.loaded && !outbox.error ? (
                      <p role="status">{pageView === 'drafts' ? 'Loading Drafts…' : 'Loading Sent…'}</p>
                    ) : null}
                    {outbox.loaded && !outbox.error && outbox.rows.length === 0 ? (
                      <p className="brief-inbox__empty">
                        {outbox.index > 0
                          ? 'The items on this page have moved or are no longer held.'
                          : pageView === 'drafts'
                            ? 'No drafts held in Brief for this selection. Gmail drafts outside the import window and Apple Mail drafts in mailboxes Brief has not imported are not shown.'
                            : 'No sent messages held in Brief for this selection. An Apple Mail account whose Sent mailbox is not imported shows none here.'}
                      </p>
                    ) : null}
                    {outbox.loaded ? (
                      <TooltipProvider delayDuration={400} skipDelayDuration={200}>
                        <InboxOutboxList
                          rows={outbox.rows}
                          selectedId={
                            selectedDraft ? `draft:${selectedDraft}` : recordParam ? `record:${recordParam}` : null
                          }
                          senderCard={(row) => {
                            const item = outboxItem(row);
                            // The account, then where the row lives (D1).
                            return senderCardFor(item, null, cardPlace(item, [OUTBOX_PLACE[row.kind](row.source)]));
                          }}
                          onOpen={openOutbox}
                          listRef={listRef}
                          label={listLabel}
                          onScroll={(top) => {
                            atTop.current = top < 4;
                          }}
                        />
                      </TooltipProvider>
                    ) : null}
                    {outbox.loaded ? (
                      <InboxPager
                        index={outbox.index}
                        pageSize={INBOX_PAGE_SIZE}
                        rowCount={outbox.rows.length}
                        total={outbox.meta?.total ?? null}
                        hasPrevious={outbox.hasPrevious}
                        hasNext={outbox.hasNext}
                        loading={outbox.loading}
                        onPrevious={outbox.previous}
                        onNext={outbox.next}
                        label={listLabel}
                        noun={pageView === 'drafts' ? 'drafts' : 'sent messages'}
                      />
                    ) : null}
                  </>
                ) : null}
                {threadsView && readyToRead ? (
                  <InboxThreadsView
                    choice={choice}
                    onChoose={chooseAndNavigate}
                    onOpen={openThread}
                    refreshes={threadRefreshes}
                  />
                ) : null}
                {!groupedView ? null : view.loading ? <p role="status">Loading Inbox…</p> : null}
                {groupedView && !view.loading && !view.pages.error && view.rows.length === 0 ? (
                  <p className="brief-inbox__empty">
                    {view.pages.index > 0
                      ? 'The Inbox items on this page have moved or are no longer available.'
                      : narrowedBy
                        ? // The empty state names the People and Attachments filters (for example a Contact with no
                          // parties in this selection).
                          unreadOnly
                          ? `No unread messages in Inbox ${narrowedBy} for this selection.`
                          : `No conversations ${narrowedBy} for this selection.`
                        : unreadOnly
                          ? UNREAD_EMPTY
                          : 'No received Inbox items are available for this selection. Sent and filed items remain in Content.'}
                  </p>
                ) : null}
                {view.ready && groupedView ? (
                  <TooltipProvider delayDuration={400} skipDelayDuration={200}>
                    <ol
                      ref={listRef}
                      tabIndex={-1}
                      aria-label={listLabel}
                      className="brief-inbox__list"
                      data-testid="inbox-list"
                      onScroll={(event) => {
                        atTop.current = event.currentTarget.scrollTop < 4;
                      }}
                    >
                      {view.rows.map((row) => (
                        <li key={row.id}>
                          <div data-row-id={row.id} className="brief-inbox__item">
                            <InboxRow
                              row={row}
                              selected={rowSelected(listedGroups.get(row.id))}
                              unread={
                                reads.groupUnread(readKey(row.id, mode === 'prioritized' ? 'attention' : undefined)) ??
                                row.unread === true
                              }
                              readAction={rowReadAction(
                                row.id,
                                mode === 'prioritized' ? 'attention' : undefined,
                                reads.groupUnread(readKey(row.id, mode === 'prioritized' ? 'attention' : undefined)) ??
                                  row.unread === true,
                              )}
                              messageCount={standardCounts.get(row.id)}
                              onSelect={() => selectRecord(row.id, mode === 'prioritized' ? 'attention' : undefined)}
                              cards={personCards}
                              className={recordRowClass(
                                { selected: rowSelected(listedGroups.get(row.id)) },
                                'brief-inbox__row',
                              )}
                              senderCard={senderCardFor(row, null, cardPlace(row))}
                              star={rowStar(row.id)}
                              onOpenContact={rowContactAction(row)}
                            />
                          </div>
                        </li>
                      ))}
                    </ol>
                  </TooltipProvider>
                ) : null}
                {view.ready && groupedView ? (
                  <InboxPager
                    index={view.pages.index}
                    pageSize={INBOX_PAGE_SIZE}
                    rowCount={view.rows.length}
                    total={view.total}
                    hasPrevious={view.pages.hasPrevious}
                    hasNext={view.pages.hasNext}
                    loading={view.pages.loading}
                    onPrevious={view.pages.previous}
                    onNext={view.pages.next}
                    label={listLabel}
                    noun="conversations"
                  />
                ) : null}
              </TabsContent>
              {/* Prioritized (inbox-attention, prioritized-attention-by-turn): Needs your attention, For your information and Muted by rule, each paged on its own. */}
              <TabsContent value="prioritized" className="brief-inbox__groups brief-inbox__prioritized">
                {prioritized.countsError ? (
                  <p role="alert" className="brief-inbox__guidance">
                    Attention counts are unavailable.{' '}
                    {prioritized.countsReady ? 'Last successful figures are shown. ' : ''}
                    <Button type="button" onClick={prioritized.reload}>
                      Retry
                    </Button>
                  </p>
                ) : null}
                {priorityWindows.subscriptions}
                <InboxMatchingStatus />
                <section aria-label="Needs your attention" data-testid="inbox-attention-bucket">
                  <InboxBucketHeader
                    title="Needs your attention"
                    open={attentionOpen}
                    onToggle={() => setAttentionOpen(!attentionOpen)}
                    count={prioritized.total === null ? '…' : conversationsLabel(prioritized.total)}
                    summary={
                      prioritized.total === null
                        ? '…'
                        : `${prioritized.total.toLocaleString()} waiting for you · ${messagesLabel(prioritized.messageTotal)}`
                    }
                  />
                  {attentionOpen ? (
                    <>
                      {prioritized.loading && !coverageUnavailable ? (
                        <p role="status">Loading attention items…</p>
                      ) : null}
                      {prioritized.rowsStale ? (
                        <p className="brief-inbox__guidance">
                          Rules or records changed.{' '}
                          <Button type="button" onClick={() => attention.pages.refresh({ fromStart: true })}>
                            Refresh this page
                          </Button>
                        </p>
                      ) : null}
                      {prioritized.ready &&
                      !prioritized.loading &&
                      !prioritized.error &&
                      prioritized.total === 0 &&
                      priorityDone.groups.length === 0 ? (
                        <p className="brief-inbox__empty">
                          {/* Unread is empty only when the other sections hold no unread conversation either (REV-34). */}
                          {narrowedBy
                            ? `Nothing ${narrowedBy} needs your attention for this selection.`
                            : unreadOnly && prioritized.mutedTotal === 0 && prioritized.caughtUpTotal === 0
                              ? UNREAD_EMPTY
                              : 'Nothing needs your attention for this selection.'}
                        </p>
                      ) : null}
                      {prioritized.ready ? (
                        <TooltipProvider delayDuration={400} skipDelayDuration={200}>
                          <ol
                            ref={listRef}
                            tabIndex={-1}
                            aria-label="Needs your attention conversations"
                            className="brief-inbox__list"
                            data-testid="inbox-attention-list"
                          >
                            {attentionItems()}
                          </ol>
                        </TooltipProvider>
                      ) : null}
                    </>
                  ) : null}
                </section>
                {(
                  [
                    {
                      bucket: 'caught-up',
                      title: 'For your information',
                      open: caughtUpOpen,
                      setOpen: setCaughtUpOpen,
                      hook: caughtUp,
                      ref: caughtUpRef,
                      unavailable: 'Items for your information are unavailable.',
                      countsUnavailable: 'Conversation counts in For your information are unavailable.',
                      loadingText: 'Loading items for your information…',
                      empty: 'No items for your information for this selection.',
                    },
                    {
                      bucket: 'muted',
                      title: 'Muted by rule',
                      open: mutedOpen,
                      setOpen: setMutedOpen,
                      hook: mutedView,
                      ref: mutedRef,
                      unavailable: 'Muted items are unavailable.',
                      countsUnavailable: 'Muted conversation counts are unavailable.',
                      loadingText: 'Loading muted items…',
                      empty: 'No items are muted by rule for this selection.',
                    },
                  ] as const
                ).map(
                  ({ bucket, title, open, setOpen, hook, ref, unavailable, countsUnavailable, loadingText, empty }) => (
                    // For your information and Muted by rule start collapsed; each reads its page only while open.
                    <section key={bucket} aria-label={title} data-testid={`inbox-${bucket}-bucket`}>
                      <InboxBucketHeader
                        title={title}
                        open={open}
                        onToggle={() => {
                          // Only the user's open asks to reveal the section; a collapse cancels it.
                          revealSection.current = open ? null : bucket;
                          setOpen(!open);
                        }}
                        count={hook.total === null ? '…' : conversationsLabel(hook.total)}
                        summary={
                          hook.total === null
                            ? '…'
                            : `${conversationsLabel(hook.total)} · ${messagesLabel(hook.messageTotal)}`
                        }
                        pager={open && hook.pages.loaded ? sectionPager(bucket, title) : null}
                      />
                      {hook.countsError ? (
                        <p role="alert">
                          {countsUnavailable} {hook.countsReady ? 'Last successful figures are shown. ' : ''}
                          <Button type="button" onClick={hook.reload}>
                            Retry
                          </Button>
                        </p>
                      ) : null}
                      {open ? (
                        <>
                          {!hook.pages.loaded && !hook.pages.error ? <p role="status">{loadingText}</p> : null}
                          {hook.pages.error ? (
                            <p role="alert" className="brief-inbox__guidance">
                              {unavailable} {hook.rows.length ? 'Showing the last successful page. ' : ''}
                              <Button type="button" onClick={() => hook.pages.refresh({ fromStart: true })}>
                                Retry
                              </Button>
                            </p>
                          ) : null}
                          {hook.pages.stale ? (
                            <p className="brief-inbox__guidance">
                              Rules or records changed.{' '}
                              <Button type="button" onClick={() => hook.pages.refresh({ fromStart: true })}>
                                Refresh this page
                              </Button>
                            </p>
                          ) : null}
                          {hook.pages.loaded && !hook.pages.error && !shownSectionRows(bucket, hook.rows).length ? (
                            <p className="brief-inbox__empty">{empty}</p>
                          ) : null}
                          <TooltipProvider delayDuration={400} skipDelayDuration={200}>
                            <ol
                              ref={ref}
                              tabIndex={-1}
                              className="brief-inbox__list"
                              aria-label={`${title} conversations`}
                              data-testid={`inbox-${bucket}-list`}
                            >
                              {shownSectionRows(bucket, hook.rows).map((row) => prioritizedItem(bucket, row))}
                            </ol>
                          </TooltipProvider>
                        </>
                      ) : null}
                    </section>
                  ),
                )}
              </TabsContent>
            </div>
          </Tabs>
        </section>
        <ConversationReaderFrame
          previewKey={readerOpening}
          heading={
            readerTitle?.recordId === selectedRecord && readerTitle.opening === readerOpening ? readerTitle : undefined
          }
          layout={
            recordParam && !composing
              ? {
                  expanded: readerExpanded,
                  onToggleExpanded: () => setWidthChoice({ opening: readerOpening, expanded: !readerExpanded }),
                }
              : undefined
          }
          readerOpen={!!recordParam}
          // The composer's Escape is its own: it closes the composer and keeps the draft.
          closeOnEscape={!!openedParam && !composing}
          source={matchingTarget?.conversation.source}
          accountLabel={matchingTarget ? accountLabels.get(matchingTarget.conversation.accountId) : undefined}
          conversationKind={readerTitle?.recordId === selectedRecord ? readerTitle.conversationKind : undefined}
          timestamp={selectedRow?.timestamp}
          unread={selectedUnread}
          onToggleRead={toggleRead ?? undefined}
          onClose={closeReader}
          headingRef={readerHeading}
          starShortcut
          actions={
            // Star or Remove star (S), set for a star of any origin (useReaderStars: the listed row's, else re-read).
            // A mail reader shows one star, the selected message's, in its sender line (unify-inbox-reader-headers
            // D3): it gets no conversation star here.
            matchingTarget && !isMailActionSource(matchingTarget.conversation.source) ? (
              <InboxStar
                key={JSON.stringify(matchingTarget.conversation)}
                conversation={matchingTarget.conversation}
                origins={readerStars?.stars}
                starred={readerStars?.starred}
                hiddenOrigins={readerStars?.hiddenStars}
              />
            ) : null
          }
        >
          {composing ? (
            <InboxComposePane
              key={composeKey}
              draft={composeDraft}
              resume={composeResume}
              choice={choice}
              choiceReady={choiceLoaded}
              gmailAccounts={
                list.summariesReady
                  ? list.summaries.flatMap((value) =>
                      value.source === 'gmail' && value.accountId && value.phase !== 'cleanup-pending'
                        ? [{ accountId: value.accountId, label: value.label, address: value.address ?? value.label }]
                        : [],
                    )
                  : null
              }
              onClosed={closeComposer}
            />
          ) : recordParam ? (
            <>
              {coveragePending ? (
                <p role={coverageUnavailable ? 'alert' : 'status'}>
                  {coverageUnavailable
                    ? 'Cannot verify the selected account until source coverage is available. Retry above.'
                    : 'Checking the selected account…'}
                </p>
              ) : selectionUnavailable ? (
                <p role="alert">This item is unavailable in the selected Inbox source or account.</p>
              ) : selectedRecord ? (
                <>
                  {reads.error && (
                    <p role="alert">
                      {reads.error} <Button onClick={reads.retry}>Retry read choice</Button>
                    </p>
                  )}
                  {/* A held mail draft (inbox-filters): MailDetail offers Open in Gmail, Apple Mail or Outlook. A Gmail
                      draft adds Edit draft, the reader's one Primary action (add-gmail-compose); the others are read-only. */}
                  {pageView === 'drafts' && selectedGroup && inboxGroupOf(selectedGroup.source) === 'email' ? (
                    editsDraftInBrief(selectedGroup.source) ? (
                      openMailDraftId ? (
                        <div className="brief-inbox__reader-note">
                          <Button
                            size="compact"
                            data-testid="inbox-edit-draft"
                            onClick={() => navigateDrilldown(editDraftPath(openMailDraftId))}
                          >
                            Edit draft
                          </Button>
                        </div>
                      ) : null
                    ) : (
                      <p className="brief-inbox__reader-note" data-testid="inbox-mail-draft-note">
                        {mailDraftNotice(selectedGroup.source)}
                      </p>
                    )
                  ) : null}
                  <InboxConversationReader
                    sessionKey={visit}
                    fallbackScope={readerFallback}
                    request={{
                      scope: selectedScope,
                      recordId: selectedRecord,
                      ...(selectedGroup ? { conversation: selectedGroup } : {}),
                      ...(params.get('context') === '1' && selectedGroup ? { context: true } : {}),
                    }}
                    onSelect={selectTarget}
                    onTarget={setTarget}
                    onHeading={(value) => {
                      if (currentReaderOpening.current === readerOpening)
                        setReaderTitle(value ? { ...value, opening: readerOpening } : null);
                    }}
                    onRecord={setRecordRow}
                    onDisplayed={onDisplayed}
                    onReadChoice={reads.chooseUnread}
                  />
                </>
              ) : null}
            </>
          ) : earlierTeamsLink ? (
            earlierTeamsLink.state === 'failed' ? (
              <div role="alert" className="brief-inbox__guidance" data-testid="inbox-teams-link">
                <p>Couldn’t open the Microsoft Teams conversation.</p>
                <Button onClick={earlierTeamsLink.retry}>Retry</Button>
              </div>
            ) : (
              <p role="status" className="brief-inbox__guidance" data-testid="inbox-teams-link">
                {earlierTeamsLink.state === 'unavailable'
                  ? 'This Microsoft Teams conversation is no longer in Brief.'
                  : 'Opening the Microsoft Teams conversation…'}
              </p>
            )
          ) : selectedDraft ? (
            <>
              {/* A local chat draft: its source bar names where it is saved, then its editable composer. */}
              <div className="brief-inbox__reader-head" data-testid="inbox-reader-bar">
                <h2 ref={readerHeading} tabIndex={-1} className="brief-visually-hidden">
                  Local draft
                </h2>
                {openDraftRow ? (
                  <span className="brief-inbox__reader-source">
                    <SourceLogo source={openDraftRow.source} size={16} />
                    <strong>{CONTENT_SOURCE_LABELS[openDraftRow.source]}</strong>
                    <span className="brief-inbox__reader-account">{accountLabels.get(openDraftRow.accountId)}</span>
                  </span>
                ) : (
                  <span />
                )}
                <span className="brief-inbox__reader-actions">
                  <IconButton
                    variant="ghost"
                    size="compact"

                    data-testid="inbox-close-reader"
                    label="Close reader"
                    aria-keyshortcuts="Escape"
                    title="Close (Esc)"
                    onClick={closeReader}
                  >
                    <Icon name="close" size={18} />
                  </IconButton>
                </span>
              </div>
              <LocalDraftEditor
                key={selectedDraft}
                id={selectedDraft}
                embedded
                whatsappAccountId={openDraftRow?.source === 'whatsapp' ? openDraftRow.accountId : null}
              />
            </>
          ) : (
            <div className="brief-inbox__overview">
              <div className="brief-inbox__overview-copy">
                <h2>Nothing open</h2>
                <p>
                  {mode === 'prioritized' ? 'Your attention rules group imported records on this device. ' : ''}Choose a
                  message to read it here. To ask about your messages, write a question; Brief sends it to the Ask
                  backend chosen in Settings only when you send it from Ask.
                </p>
              </div>
              <AskDraftComposer />
            </div>
          )}
        </ConversationReaderFrame>
      </div>
    </main>
  );
}
