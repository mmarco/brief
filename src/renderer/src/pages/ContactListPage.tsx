import { brief } from '../lib/brief.js';
/** Consolidated People list. Queries remain alphabetical and cursor based. */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { DrilldownLink as Link } from '../components/NavigationLink.js';
import {
  useNavigationNavigate,
  useNavigationSearchParams,
  useNavigationVisitStore,
} from '../lib/navigationHistoryContext.js';
import type { ContactFilter, ContactSummary } from '../../../shared/web/types.js';
import type { ContactGroupsView } from '../../../shared/web/contactManagement.js';
import { levelOfAttention } from '../../../shared/web/attention.js';
import { dateOfAllDayKey } from '../../../shared/web/allDayDate.js';
import { Button } from '../components/ui/button.js';
import { LevelMark } from '../components/LevelMark.js';
import { NewContactDialog } from '../components/contacts/NewContactDialog.js';
import { useContactGroups, type ContactGroupsState } from '../lib/useContactGroups.js';
import { favoriteOriginLabel } from '../components/contacts/PersonRowContent.js';
import { Avatar } from '../components/Avatar.js';
import { CONTENT_SOURCE_LABELS } from '../components/content/sourceLabels';
import { formatListDate } from '../lib/listDate.js';
import { attentionCellText, manageAttentionHref, personFacts } from '../components/people/allContacts.js';
import { AttentionSourceTooltip } from '../components/people/AttentionSourceTooltip.js';
import { PeopleTabs } from '../components/people/PeopleTabs.js';
import { usePeopleReviewCount } from '../lib/usePeopleReviewCount.js';
import { legacyPeopleRedirect, resolvePeopleLocation, type PeopleTab } from './peopleLocation.js';
import { MessageTypeBoard } from '../components/people/MessageTypesBoard.js';
import '../styles/attention.css';
import { groupOriginLabel } from '../components/people/groupParts.js';
import { AllContactsGroups } from '../components/people/AllContactsGroups.js';
import { AttentionRulesTab } from '../components/people/AttentionRulesTab.js';
import { ReviewTab } from '../components/people/ReviewTab.js';
import { Segmented } from '../components/ui/segmented.js';
import { Icon } from '../components/ui/Icon.js';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu.js';
import { useSourceDataChanged } from '../lib/useSourceDataChanged.js';
import { LIST_PAGE_SIZE, useCursorPages, useListVisit, type PagePosition } from '../lib/useCursorPages.js';
import { usePageFocus } from '../lib/usePageFocus.js';
import { useVisitRowAnchor } from '../lib/useVisitRowAnchor.js';
import { PageControls } from '../components/PageControls.js';
import '../styles/contact.css';
import '../styles/contact-management.css';
import '../styles/people-tabs.css';

type PeopleMeta = {
  total: number;
  counts: Record<ContactFilter, number>;
  statusCounts?: Record<'all' | 'known' | 'unknown', number>;
  updating?: boolean;
};
type SavedPeople = PagePosition & { filter: ContactFilter; group?: string | null; status?: string; query?: string };

// Browser Back restores the old location key. The page's Back link passes it
// in route state. This cache holds page positions, never Contact details.
const savedPages = new Map<string, SavedPeople>();
/** Contact decisions can change list membership while this route is unmounted. */
export function invalidatePeopleListCache(): void {
  savedPages.clear();
}
let cacheInvalidationListening: unknown = null;

export { markContactDecisionPending, usePendingContactDecisions } from '../lib/pendingContactDecisions.js';
import { usePendingContactDecisions } from '../lib/pendingContactDecisions.js';

function savePage(key: string, state: SavedPeople): void {
  // A selected list can outlive both People routes while the user visits Ask
  // or Settings. Keep one app-lifetime source listener for that cached state.
  if (cacheInvalidationListening !== brief() && brief().onSourceDataChanged) {
    // Only a Contact decision (announced as 'contacts') can move people between
    // pages; an import's Back still returns to its page and re-reads it.
    brief().onSourceDataChanged((change) => {
      if (!change || change.accountId === 'contacts') invalidatePeopleListCache();
    });
    cacheInvalidationListening = brief();
  }
  savedPages.delete(key);
  savedPages.set(key, state);
  if (savedPages.size > 8) savedPages.delete(savedPages.keys().next().value!);
}

/**
 * People › All contacts › People (restructure-people-three-tabs): the consolidated list with search, the Group
 * picker, People or Services and the order. A row shows its attention and never changes it: Manage attention opens
 * the board.
 */
function AllContactsView({
  groups,
  listToggle,
  onTotals,
}: {
  groups: ContactGroupsState;
  listToggle: ReactNode;
  onTotals(totals: { people: number; services: number } | null): void;
}): JSX.Element {
  const location = useLocation();
  const visit = useListVisit();
  const visits = useNavigationVisitStore();
  const [params, setParams] = useNavigationSearchParams();
  const rawFilter = params.get('filter');
  const filter: ContactFilter = rawFilter === 'services' || rawFilter === 'all' ? rawFilter : 'people';
  const rawStatus = params.get('status');
  const query = params.get('query') ?? '';
  const pending = usePendingContactDecisions();
  // One Group, a built-in set (favorites, unknown) or 'none'.
  const group = params.get('group');
  // All contacts lists the people the user knows. A Group or built-in scope lists all of its members, Unknown
  // senders have their own scope, and a search finds both.
  const status: 'all' | 'known' | 'unknown' =
    rawStatus === 'known' || rawStatus === 'unknown' ? rawStatus : query || group ? 'all' : 'known';
  // A–Z is the default: Recent first orders every matching Contact before the page (fidelity V10).
  const order: 'name' | 'recent' = params.get('order') === 'recent' ? 'recent' : 'name';
  const restoreKey = (location.state as { restorePeopleKey?: string } | null)?.restorePeopleKey;
  const [sourceRevision, setSourceRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const savedKey = restoreKey ?? visit;
  const saved = savedPages.get(savedKey) ?? visits.get<SavedPeople>(savedKey, 'people:list');
  // Counts come with a first page; a later page asks for them only while this
  // list has none (Back restored page 3), and otherwise keeps page 1's.
  const listKey = `${visit}:${filter}:${group ?? ''}:${status}:${query}:${order}:${sourceRevision}`;
  const countsFor = useRef<string | null>(null);
  // An import can change the counts too: reads ask for fresh ones until a
  // reply requested after the latest import brings them.
  const imports = useRef(0);
  const countsFresh = useRef(0);
  const read = useCallback(
    (cursor: string | null, lane: 'foreground' | 'background' = 'foreground') => {
      const asked = imports.current;
      return brief(lane)
        .listContactsPage(
          cursor
            ? {
                limit: LIST_PAGE_SIZE,
                cursor,
                filter,
                ...(group ? { group } : {}),
                ...(status !== 'all' ? { status } : {}),
                ...(query ? { query } : {}),
                ...(order === 'recent' ? { order } : {}),
                ...(countsFor.current === listKey && countsFresh.current === imports.current ? {} : { counts: true }),
              }
            : {
                limit: LIST_PAGE_SIZE,
                filter,
                ...(group ? { group } : {}),
                ...(status !== 'all' ? { status } : {}),
                ...(query ? { query } : {}),
                ...(order === 'recent' ? { order } : {}),
              },
        )
        .then((response) => {
          if (response.total !== undefined && response.counts)
            countsFresh.current = Math.max(countsFresh.current, asked);
          return {
            items: response.items,
            nextCursor: response.nextCursor,
            ...(response.total !== undefined && response.counts
              ? {
                  meta: {
                    total: response.total,
                    counts: response.counts,
                    ...(response.statusCounts ? { statusCounts: response.statusCounts } : {}),
                    ...(response.updating ? { updating: true } : {}),
                  },
                }
              : {}),
          };
        })
        .catch((err: unknown) => {
          // Recent first: the listed set changed under a continuation. Start again on page 1 and say so.
          if (cursor && /contacts-changed/.test(err instanceof Error ? err.message : String(err))) {
            setNotice('Contacts changed. The list starts again on page 1.');
            invalidatePeopleListCache();
            setSourceRevision((value) => value + 1);
            return { items: [], nextCursor: null };
          }
          throw err;
        });
    },
    [filter, group, status, query, order, listKey],
  );
  const pages = useCursorPages<ContactSummary, PeopleMeta>({
    key: listKey,
    read,
    restore:
      sourceRevision === 0 &&
      saved?.filter === filter &&
      (saved.group ?? null) === group &&
      (saved.status ?? 'all') === status &&
      (saved.query ?? '') === query
        ? saved
        : undefined,
  });
  countsFor.current = pages.meta ? pages.key : null;
  // The Contact opened from this entry, so Back focuses it on the same page.
  const focusId = useRef<string | undefined>(saved?.focusId);
  const { starts, index } = pages.position;
  const startsKey = JSON.stringify(starts);
  useEffect(() => {
    if (!pages.loaded) return;
    const position: SavedPeople = {
      starts: JSON.parse(startsKey) as Array<string | null>,
      index,
      filter,
      group,
      status,
      query,
      focusId: focusId.current,
    };
    savePage(visit, position);
    visits.set(visit, 'people:list', position);
  }, [visit, visits, filter, group, status, query, startsKey, index, pages.loaded]);
  usePageFocus(listRef, pages.turns, pages.restoredFocusId, pages.rows.length);

  // A Contact decision can move people across pages, so it starts again on
  // page 1; an import keeps the page and says it changed (`changed`).
  const changed = pages.changed;
  useSourceDataChanged(
    useCallback(
      (change) => {
        if (change.accountId !== 'contacts') {
          imports.current++;
          changed();
          return;
        }
        invalidatePeopleListCache();
        setSourceRevision((value) => value + 1);
      },
      [changed],
    ),
  );

  const changeFilter = (next: ContactFilter): void => {
    if (next === filter) return;
    focusId.current = undefined;
    savedPages.delete(visit);
    visits.update<SavedPeople>(visit, 'people:list', () => undefined);
    setNotice('');
    setParams(withParams(params, { filter: next === 'people' ? null : next }));
  };
  /** A group tab ('all' clears it), or a change of order; each starts on page 1. */
  const changeGroup = (next: string): void => {
    if ((next === 'all' ? null : next) === group) return;
    focusId.current = undefined;
    savedPages.delete(visit);
    visits.update<SavedPeople>(visit, 'people:list', () => undefined);
    setParams(withParams(params, { group: next === 'all' ? null : next, order: null }));
  };
  const changeOrder = (next: 'name' | 'recent'): void => {
    if (next === order) return;
    focusId.current = undefined;
    savedPages.delete(visit);
    visits.update<SavedPeople>(visit, 'people:list', () => undefined);
    setParams(withParams(params, { order: next === 'recent' ? 'recent' : null }));
  };
  const rows = pages.loaded && !(pages.error && pages.rows.length === 0) ? pages.rows : null;
  useVisitRowAnchor(
    listRef,
    visit,
    `people:${filter}:${group ?? ''}:${order}:${status}:${query}`,
    rows !== null && !pages.error,
    `${pages.index}:${rows?.map((person) => person.id).join('\u0000') ?? ''}`,
  );
  const meta: PeopleMeta = pages.meta ?? { total: 0, counts: { all: 0, people: 0, services: 0 } };
  const noun = filter === 'services' ? 'service' : filter === 'all' ? 'Contact' : 'person';
  const nouns = filter === 'people' ? 'people' : noun + 's';
  const counted = (n: number): string => n.toLocaleString() + ' ' + (n === 1 ? noun : nouns);

  const totalPeople = pages.meta?.counts.people,
    totalServices = pages.meta?.counts.services;
  useEffect(
    () =>
      onTotals(
        totalPeople === undefined || totalServices === undefined
          ? null
          : { people: totalPeople, services: totalServices },
      ),
    [totalPeople, totalServices, onTotals],
  );

  /** One row: who the person is, the attention they have and where it comes from, and the last interaction. */
  const personRow = (person: ContactSummary): JSX.Element => {
    const attention = person.attention ? attentionCellText(person.attention, person.displayName) : null;
    return (
      <div key={person.id} role="listitem" data-row-id={person.id} className="contact-list__item brief-people__row">
        <Link
          to={'/contact/' + encodeURIComponent(person.id)}
          state={{ peopleReturn: { listKey: visit, filter } }}
          onClick={() => {
            focusId.current = person.id;
            const position = { ...pages.position, filter, group, status, query, focusId: person.id };
            savePage(visit, position);
            visits.set(visit, 'people:list', position);
          }}
          className="contact-list__link brief-people__row-link"
          data-contact-id={person.id}
        >
          <Avatar name={person.displayName} uri={person.avatarUri} nameKnown={person.nameKnown} size="md" />
          <span className="contact-list__identity">
            <strong className="contact-list__name">
              {person.displayName}
              {person.favorite ? (
                <>
                  {' '}
                  <Icon name="star" size={16} className="brief-people__star" aria-label="Favorite" />
                </>
              ) : null}
            </strong>
            <span className="contact-list__metadata">
              {personFacts(person)}
              {pending.has(person.id) ? ' · Change saved, regrouping' : ''}
            </span>
            {person.favoriteOrigins?.length ? (
              <span className="brief-cm-meta" data-testid="favorite-origins">
                {person.favoriteOrigins.map(favoriteOriginLabel).join(' · ')}
              </span>
            ) : null}
            {person.status === 'unknown' && person.nameSuggestions?.[0] ? (
              <span className="brief-cm-meta">
                Name suggested: {person.nameSuggestions[0].name} ·{' '}
                {CONTENT_SOURCE_LABELS[
                  person.nameSuggestions[0].evidence[0]?.source as keyof typeof CONTENT_SOURCE_LABELS
                ] ?? 'Source'}
              </span>
            ) : null}
          </span>
        </Link>
        <span className="brief-people__cell-attention" data-testid="people-attention-cell">
          {person.attention && attention ? (
            <AttentionSourceTooltip contactId={person.id} displayName={person.displayName} mode="current">
              <button
                type="button"
                className={
                  attention.explicit
                    ? 'brief-people__attention brief-people__attention--explicit'
                    : 'brief-people__attention'
                }
              >
                <LevelMark level={levelOfAttention(person.attention.level)} />
                <span>{attention.text}</span>
              </button>
            </AttentionSourceTooltip>
          ) : null}
        </span>
        <span className="brief-people__cell-last">
          {person.lastInteractionAt === null ? (
            <span className="brief-people__undated">No date</span>
          ) : (
            <time
              dateTime={
                person.lastInteractionAllDay
                  ? dateOfAllDayKey(person.lastInteractionAt)
                  : new Date(person.lastInteractionAt).toISOString()
              }
            >
              {formatListDate(person.lastInteractionAt, person.lastInteractionAllDay === true, Date.now())}
            </time>
          )}
        </span>
        <span className="brief-people__cell-manage">
          <Button asChild variant="secondary" size="compact" className="brief-people__manage">
            <Link to={manageAttentionHref({ kind: 'contact', id: person.id })} data-testid="people-manage-attention">
              <Icon name="tune" size={16} />
              Manage attention
            </Link>
          </Button>
        </span>
      </div>
    );
  };

  return (
    <>
      <div className="brief-people__toolbar brief-people__toolbar--tabs">
        {listToggle}
        <label className="brief-people__search">
          <Icon name="search" size={16} />
          <span className="sr-only">Search People</span>
          <input
            type="search"
            aria-label="Search People"
            placeholder="Find someone by name, role or address"
            value={query}
            maxLength={256}
            onChange={(event) => setParams(withParams(params, { query: event.target.value || null }))}
          />
        </label>
        <GroupPicker groups={groups.view} selected={group} onSelect={changeGroup} />
        <Segmented<ContactFilter>
          label="Which Contacts to show"
          value={filter === 'services' ? 'services' : 'people'}
          onChange={changeFilter}
          className="contact-list__filter"
          options={[
            { value: 'people', label: 'People' },
            { value: 'services', label: 'Services' },
          ]}
        />
        <OrderMenu order={order} onSelect={changeOrder} />
      </div>
      {groups.view?.nextCursor ? (
        <Button variant="ghost" disabled={groups.loadingMore} onClick={groups.more}>
          Show more groups
        </Button>
      ) : null}
      {groups.error ? (
        <p role="status" className="brief-people__notice">
          Groups could not be loaded.{' '}
          <Button variant="ghost" size="compact" type="button" onClick={groups.reload}>
            Retry
          </Button>
        </p>
      ) : null}
      {pages.meta?.updating ? (
        <p role="status" className="brief-people__notice" data-testid="people-updating">
          Updating Contacts… People may move between groups as this finishes.
        </p>
      ) : null}
      <>
        {
          <>
            <div className="brief-people__columns" data-testid="people-columns">
              <span data-testid="people-count-heading">
                {rows ? counted(meta.total) : pages.error ? 'People unavailable' : 'Loading People…'}
              </span>
              <span>Attention</span>
              <span>Last</span>
              <span />
            </div>
            {notice ? (
              <p role="status" className="brief-people__notice">
                {notice}
              </p>
            ) : null}
            {pages.stale ? (
              <p role="status" className="brief-people__notice">
                Contacts changed.{' '}
                <Button variant="ghost" size="compact" type="button" onClick={() => pages.refresh()}>
                  Refresh
                </Button>{' '}
                to update this page.
              </p>
            ) : null}
            {pages.error ? (
              <p role="alert" className="brief-people__notice">
                Could not load People: {pages.error}{' '}
                <Button variant="ghost" size="compact" type="button" onClick={pages.retry}>
                  Retry
                </Button>
              </p>
            ) : null}
            {rows === null ? (
              pages.error ? null : (
                <p role="status" className="brief-people__empty">
                  Loading Contacts…
                </p>
              )
            ) : rows.length === 0 && pages.index === 0 ? (
              group === 'favorites' ? (
                <p className="brief-people__empty" data-testid="people-favorites-empty">
                  You have no favorites yet. Add one with the star on a person&apos;s page.{' '}
                  <Button variant="ghost" size="compact" type="button" onClick={() => changeGroup('all')}>
                    All groups
                  </Button>
                </p>
              ) : (
                <p className="brief-people__empty">No {nouns} are available in this view.</p>
              )
            ) : (
              <>
                <div
                  ref={listRef}
                  tabIndex={-1}
                  role="list"
                  aria-label={`${filter === 'services' ? 'Services' : filter === 'all' ? 'Contacts' : 'People'} list`}
                  className="contact-list brief-people__list"
                  data-testid="people-list"
                >
                  {rows.length === 0 ? (
                    <p className="brief-people__empty">The Contacts on this page are no longer listed.</p>
                  ) : null}
                  {rows.map((person) => personRow(person))}
                </div>
                <PageControls
                  index={pages.index}
                  pageSize={LIST_PAGE_SIZE}
                  rowCount={rows.length}
                  total={meta.total}
                  hasPrevious={pages.hasPrevious}
                  hasNext={pages.hasNext}
                  loading={pages.loading}
                  onPrevious={pages.previous}
                  onNext={pages.next}
                  label={filter === 'services' ? 'Services' : filter === 'all' ? 'Contacts' : 'People'}
                  noun={meta.total === 1 ? noun : nouns}
                />
              </>
            )}
          </>
        }
      </>
    </>
  );
}

/**
 * People (restructure-people-three-tabs D1): one route with three tabs. This page owns the header, the tabs and the
 * address; each tab's body is its own component. An earlier People address is replaced by its current one.
 */
export function ContactListPage(): JSX.Element {
  const [params, setParams] = useNavigationSearchParams();
  const location = useLocation();
  const review = usePeopleReviewCount();
  // The count this visit opened with decides a tab that the address does not name, so the tab never jumps when the
  // count arrives later.
  const opened = useRef<{ key: string; count: number | null } | null>(null);
  if (opened.current?.key !== location.key) opened.current = { key: location.key, count: review?.total ?? null };
  const place = resolvePeopleLocation(params, opened.current.count);
  const groups = useContactGroups();
  const pending = usePendingContactDecisions();
  const navigate = useNavigationNavigate('drilldown');
  const [creating, setCreating] = useState(false);
  const [listTotals, setListTotals] = useState<{ people: number; services: number } | null>(null);
  const legacy = legacyPeopleRedirect('/contacts', params);
  // An address that names no tab gets the tab this visit resolved, so Back and a relaunch return to the same tab.
  const unnamed = !legacy && !params.has('view');
  const resolvedTab = place.tab;
  useEffect(() => {
    if (!unnamed) return;
    const next = new URLSearchParams(params);
    next.set('view', resolvedTab);
    setParams(next, { replace: true });
  }, [unnamed, resolvedTab]);
  if (legacy) return <Navigate replace to={legacy} />;
  const listToggle = (
    <Segmented<'people' | 'groups'>
      label="All contacts lists"
      value={place.list}
      testId="people-list-toggle"
      onChange={(next) => {
        if (next !== place.list)
          setParams(new URLSearchParams(next === 'groups' ? { view: 'all', list: 'groups' } : { view: 'all' }));
      }}
      options={[
        { value: 'people', label: 'People' },
        { value: 'groups', label: 'Groups' },
      ]}
    />
  );
  const selectTab = (next: PeopleTab): void => {
    if (next !== place.tab) setParams(new URLSearchParams({ view: next }));
  };
  return (
    <main className="page brief-people brief-people--tabs" data-testid="people-list-page" data-people-tab={place.tab}>
      <div className="brief-people__tabs-primary">
        <PeopleTabs
          tab={place.tab}
          review={review}
          listTotals={place.tab === 'all' && place.list === 'people' ? listTotals : undefined}
          onSelect={selectTab}
          onNewContact={() => setCreating(true)}
        />
        <NewContactDialog
          open={creating}
          groups={groups.view}
          onOpenChange={setCreating}
          onCreated={(id) => {
            setCreating(false);
            navigate('/contact/' + encodeURIComponent(id));
          }}
        />
        {pending.size ? (
          <p role="status" className="brief-people__notice" data-testid="people-decision-pending">
            Your change is saved. People will regroup when it finishes.
          </p>
        ) : null}
        {place.tab === 'review' ? (
          <ReviewTab
            review={review}
            item={params.get('item')}
            onItem={(ref) =>
              setParams(new URLSearchParams(ref ? { view: 'review', item: ref } : { view: 'review' }), {
                replace: true,
              })
            }
          />
        ) : place.tab === 'attention' ? (
          <AttentionRulesTab
            rules={place.rules}
            focus={place.focus}
            review={review}
            onRules={(next) =>
              setParams(
                new URLSearchParams(
                  next === 'messages' ? { view: 'attention', rules: 'messages' } : { view: 'attention' },
                ),
              )
            }
            onFocus={(next) =>
              setParams(
                new URLSearchParams(
                  next ? { view: 'attention', focus: `${next.kind}:${next.id}` } : { view: 'attention' },
                ),
                { replace: next === null },
              )
            }
            messageTypes={(props) => <MessageTypeBoard {...props} />}
          />
        ) : place.list === 'groups' ? (
          <AllContactsGroups listToggle={listToggle} review={review} />
        ) : (
          <AllContactsView groups={groups} listToggle={listToggle} onTotals={setListTotals} />
        )}
      </div>
    </main>
  );
}

/**
 * The bounded Group picker (restructure-people-three-tabs): All groups, Favorites, each loaded Group with its origin
 * and count, No group and Unknown senders. More Groups load with Show more groups.
 */
function GroupPicker({
  groups,
  selected,
  onSelect,
}: {
  groups: ContactGroupsView | null;
  selected: string | null;
  onSelect(id: string): void;
}): JSX.Element {
  const loaded = groups?.groups ?? [];
  const options = [
    { id: 'all', label: 'All groups' },
    { id: 'favorites', label: 'Favorites' },
    ...(selected && !['none', 'favorites', 'unknown'].includes(selected) && !loaded.some((g) => g.id === selected)
      ? [{ id: selected, label: 'Selected group' }]
      : []),
    ...loaded.map((g) => ({
      id: g.id,
      label: `${g.name} · ${groupOriginLabel(g)} (${g.memberCount.toLocaleString()})`,
    })),
    {
      id: 'none',
      label: groups
        ? `No group (${(groups.ungrouped.people + groups.ungrouped.services).toLocaleString()})`
        : 'No group',
    },
    { id: 'unknown', label: 'Unknown senders' },
  ];
  const current = options.find((o) => o.id === (selected ?? 'all')) ?? options[0]!;
  return (
    <div className="brief-people__group-picker">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="secondary"
            size="compact"
            aria-label={`Group: ${current.label}`}
            data-testid="people-group-picker"
          >
            <Icon name="group" size={16} />
            <span>{current.label}</span>
            <Icon name="expand_more" size={16} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" aria-label="Narrow People by group">
          <DropdownMenuRadioGroup
            value={current.id}
            onValueChange={(value) => {
              if (value !== current.id) onSelect(value);
            }}
          >
            {options.map((option) => (
              <DropdownMenuRadioItem key={option.id} value={option.id} className="brief-people__menu-item">
                <span className="brief-people__menu-label">{option.label}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** A–Z or Recent first. */
function OrderMenu({
  order,
  onSelect,
}: {
  order: 'name' | 'recent';
  onSelect(next: 'name' | 'recent'): void;
}): JSX.Element {
  const labels = { name: 'A–Z', recent: 'Recent first' } as const;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="compact" aria-label={`Order: ${labels[order]}`} data-testid="people-order">
          <span>{labels[order]}</span>
          <Icon name="expand_more" size={16} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" aria-label="Order People">
        <DropdownMenuRadioGroup
          value={order}
          onValueChange={(value) => onSelect(value === 'recent' ? 'recent' : 'name')}
        >
          {(['name', 'recent'] as const).map((option) => (
            <DropdownMenuRadioItem key={option} value={option} className="brief-people__menu-item">
              <span className="brief-people__menu-label">{labels[option]}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A copy of the search params with some set or removed (null). */
function withParams(params: URLSearchParams, changes: Record<string, string | null>): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) next.delete(key);
    else next.set(key, value);
  }
  return next;
}
