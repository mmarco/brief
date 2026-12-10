/**
 * The one Inbox source choice, the sidebar filters' disclosure (consolidate-inbox-filters, Decision 2), and the Filters
 * row's disclosure and the list's sort (harmonize-inbox-view-controls D2, D3). Main reads it; writes go through
 * writeWithoutHolding.
 */
import type { Db } from '../index';
import { stmt } from '../statements';
import {
  INBOX_ALL_CHOICE,
  INBOX_SORTS,
  type InboxNavigationState,
  type InboxSort,
  type InboxSourceChoice,
} from '../../shared/web/inboxConversations';
import { INBOX_SCHEMA } from '../../shared/web/ipc/inboxSchema';
import { requireSource } from '../../source/contract';
import { visibleInboxAccounts } from './inboxMembership';

/** A source choice can be shown: its account (or, with none named, some account of its source) is visible. */
function usable(db: Db, choice: InboxSourceChoice): boolean {
  if (choice.kind !== 'source') return true;
  return visibleInboxAccounts(db).some(
    (a) => a.source === choice.source && (choice.accountId === null || a.id === choice.accountId),
  );
}

const isSort = (value: string): value is InboxSort => (INBOX_SORTS as readonly string[]).includes(value);

/** The saved state; a choice whose account is gone, deleting or disconnecting reads as All sources. */
export function getInboxNavigation(db: Db): InboxNavigationState {
  const row = stmt(
    db,
    'SELECT choice_json choice,filters_shown shown,filters_row_shown rowShown,list_sort sort,explicit_sort explicitSort FROM inbox_navigation_state WHERE id=1',
  ).get() as { choice: string; shown: number; rowShown: number; sort: string; explicitSort: number } | undefined;
  if (!row) return { choice: INBOX_ALL_CHOICE, filtersShown: true, filtersRowShown: true, sort: 'newest' };
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(row.choice);
  } catch {
    parsed = null;
  }
  const valid = INBOX_SCHEMA.choice.safeParse(parsed);
  // The table's CHECK keeps the sort valid; a value it does not know reads as the default.
  const kept = {
    filtersShown: row.shown === 1,
    filtersRowShown: row.rowShown === 1,
    ...(row.explicitSort ? { explicitSort: true as const } : {}),
    sort: isSort(row.sort) ? row.sort : 'newest',
  } as const;
  if (!valid.success) return { choice: INBOX_ALL_CHOICE, ...kept, notice: 'unreadable' };
  return { choice: usable(db, valid.data) ? valid.data : INBOX_ALL_CHOICE, ...kept };
}

/** Saves the whole state; refuses a malformed state or a choice whose account cannot be shown. */
export function setInboxNavigation(db: Db, next: InboxNavigationState, now = Date.now()): InboxNavigationState {
  const parsed = INBOX_SCHEMA.navigation.safeParse({
    choice: next.choice,
    filtersShown: next.filtersShown,
    filtersRowShown: next.filtersRowShown,
    sort: next.sort,
    explicitSort: next.explicitSort,
  });
  requireSource(parsed.success, 'invalid-inbox-navigation');
  requireSource(usable(db, parsed.data.choice), 'inbox-account-unavailable');
  stmt(
    db,
    `INSERT INTO inbox_navigation_state(id,choice_json,filters_shown,filters_row_shown,list_sort,explicit_sort,updated_at) VALUES(1,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET choice_json=excluded.choice_json,filters_shown=excluded.filters_shown,
       filters_row_shown=excluded.filters_row_shown,list_sort=excluded.list_sort,explicit_sort=excluded.explicit_sort,updated_at=excluded.updated_at`,
  ).run(
    JSON.stringify(parsed.data.choice),
    parsed.data.filtersShown ? 1 : 0,
    parsed.data.filtersRowShown ? 1 : 0,
    parsed.data.sort,
    parsed.data.explicitSort ? 1 : 0,
    now,
  );
  return getInboxNavigation(db);
}
