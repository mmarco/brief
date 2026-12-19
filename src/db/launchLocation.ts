/**
 * The launch location (complete-uat-ws10-navigation-recovery D2–D3, REV-23): the main window's last route, which the
 * next window opening loads when every object it names still exists. Main writes it as the window navigates
 * (`setLaunchLocation`, through writeWithoutHolding); the foreground reader answers `launchLocation` before the window
 * loads; account Delete, Delete from Brief and Ask chat deletion clear a location that names what they remove.
 *
 * Availability is checked per route family of `App.tsx`. A route Brief does not have, a missing or purged object, or
 * an account being deleted resolves to `null`, and the window opens the home route, Priorities. Matching is always by
 * parsed path segments and query parameters, never by substring. Nothing here logs a route or an identifier.
 */
import type { Db } from './index';
import { page, type ReaderReads } from './readerReads';
import { resolveContactId } from './contacts/contactClustering';
import { INBOX_TABLE, inboxHeldWhere } from './inbox/inboxMembership';
import { inboxGroupCondition } from './inbox/inboxConversations';
import type { InboxConversationRef } from '../shared/web/inboxConversations';

/** The longest route saved; a longer one saves the home route instead (the table's CHECK holds the same bound). */
export const LAUNCH_LOCATION_MAX_LENGTH = 2048;
/** The home route: the Priorities page (add-inbox-priorities D10). A location saved before that change keeps it. */
export const HOME_HREF = '/';

export type LaunchLocation = { href: string } | { href: null; reason: 'none' | 'unavailable' };
/** What a removal names: an account (with its records, drafts and conversations), one record, or one Ask chat. */
export type LaunchLocationScope = { accountId: string } | { recordId: string } | { chatId: string };

/** Save `href` as the one launch location; an empty or over-long route saves the home route. */
export function setLaunchLocation(db: Db, href: string, at: number): void {
  const value = href.length >= 1 && href.length <= LAUNCH_LOCATION_MAX_LENGTH ? href : HOME_HREF;
  db.prepare(
    `INSERT INTO app_launch_location(singleton,href,saved_at) VALUES(1,?,?)
     ON CONFLICT(singleton) DO UPDATE SET href=excluded.href,saved_at=excluded.saved_at`,
  ).run(value, at);
}

function savedHref(db: Db): string | null {
  const row = db.prepare('SELECT href FROM app_launch_location WHERE singleton=1').get() as
    { href: string } | undefined;
  return row?.href ?? null;
}

/** The saved location when everything it names still exists; otherwise why it cannot be opened. */
export function resolveLaunchLocation(db: Db): LaunchLocation {
  const href = savedHref(db);
  if (href === null) return { href: null, reason: 'none' };
  // A new window enters People afresh. Only an explicit review action carries focus.
  const route = parse(href);
  if (
    route?.segments.length === 1 &&
    (route.segments[0] === 'attention-rules' ||
      (route.segments[0] === 'contacts' && ['review', 'attention'].includes(route.params.get('view') ?? '')))
  )
    return { href: '/contacts' };
  return available(db, href) ? { href } : { href: null, reason: 'unavailable' };
}

/** Replace a saved location that names `scope` with the home route. Call it before the named rows are removed. */
export function clearLaunchLocationNaming(db: Db, scope: LaunchLocationScope): void {
  const href = savedHref(db);
  if (href === null) return;
  const route = parse(href);
  if (route && names(db, route, scope)) setLaunchLocation(db, HOME_HREF, Date.now());
}

export const launchReads = {
  launchLocation: page((db: Db) => resolveLaunchLocation(db)),
} satisfies ReaderReads;

interface Route {
  segments: string[];
  params: URLSearchParams;
}

function parse(href: string): Route | null {
  try {
    const url = new URL(href, 'http://brief.local');
    return { segments: url.pathname.split('/').filter(Boolean).map(decodeURIComponent), params: url.searchParams };
  } catch {
    return null;
  }
}

/** The route families App.tsx routes, without the address-only Debug page and the updating window. */
const FAMILIES = new Set([
  'inbox',
  'chat',
  'contacts',
  'attention-rules',
  'apple-contacts',
  'google-contacts',
  'contact',
  'content',
  'ask',
  'search',
  'settings',
]);

function available(db: Db, href: string): boolean {
  const route = parse(href);
  if (!route) return false;
  const [family, first, second, third] = route.segments;
  if (family === undefined) return true;
  if (!FAMILIES.has(family)) return false;
  const account = route.params.get('account');
  if (account !== null && !accountAvailable(db, account)) return false;
  switch (family) {
    case 'ask':
      if (first === undefined) return true;
      if (!exists(db, 'SELECT 1 FROM chats WHERE id=?', first)) return false;
      // A thread pane names its live record (AskPage's `threadRecord`).
      if (route.params.has('threadRecord') && !recordAvailable(db, route.params.get('threadRecord')!)) return false;
      return (
        second !== 'sources' ||
        (third !== undefined && exists(db, 'SELECT 1 FROM chat_context_items WHERE id=? AND chat_id=?', third, first))
      );
    case 'contact':
      return first === undefined || exists(db, 'SELECT 1 FROM contacts WHERE id=?', resolveContactId(db, first));
    case 'content':
      return first === undefined || recordAvailable(db, first);
    case 'chat':
      if (first === 'conversation')
        return second !== undefined && third !== undefined && conversationAvailable(db, second, third);
      if (first === 'draft') return second !== undefined && chatDraftAvailable(db, second);
      return true;
    case 'inbox':
      return inboxAvailable(db, route.params);
    default:
      return true;
  }
}

function exists(db: Db, sql: string, ...args: string[]): boolean {
  return db.prepare(sql).get(...args) !== undefined;
}

/** An account Brief still holds and is not deleting. */
function accountAvailable(db: Db, accountId: string): boolean {
  const account = db.prepare('SELECT source FROM source_accounts WHERE id=?').get(accountId) as
    { source: string } | undefined;
  if (!account) return false;
  return !db
    .prepare(
      `SELECT 1 FROM source_retention_operations
       WHERE mode='delete' AND stage<>'complete' AND source=?
         AND (all_accounts=1 OR EXISTS (SELECT 1 FROM json_each(account_ids) WHERE value=?))`,
    )
    .get(account.source, accountId);
}

/** A record Content detail can still show: current, Deleted at source or Access lost, never Deleted from Brief. */
function recordAvailable(db: Db, recordId: string): boolean {
  const row = db
    .prepare(
      `SELECT r.account_id, l.state FROM source_records r
       LEFT JOIN source_record_lifecycle l ON l.record_id=r.id WHERE r.id=?`,
    )
    .get(recordId) as { account_id: string; state: string | null } | undefined;
  return !!row && row.state !== 'deleted-from-brief' && accountAvailable(db, row.account_id);
}

const CONVERSATION_TABLES: Record<string, [table: string, column: string]> = {
  imessage: ['imessage_chats', 'chat_guid'],
  whatsapp: ['whatsapp_chats', 'chat_jid'],
  slack: ['slack_conversations', 'conversation_id'],
};

function conversationAvailable(db: Db, accountId: string, nativeId: string): boolean {
  if (!accountAvailable(db, accountId)) return false;
  const source = (db.prepare('SELECT source FROM source_accounts WHERE id=?').get(accountId) as { source: string })
    .source;
  const table = CONVERSATION_TABLES[source];
  return !!table && exists(db, `SELECT 1 FROM ${table[0]} WHERE account_id=? AND ${table[1]}=?`, accountId, nativeId);
}

function chatDraftAvailable(db: Db, draftId: string): boolean {
  const row = db.prepare('SELECT account_id FROM chat_drafts WHERE id=?').get(draftId) as
    { account_id: string } | undefined;
  return !!row && accountAvailable(db, row.account_id);
}

/** A composer's or Drafts view's `draft`: a private email draft, a chat draft or a provider draft record. */
function draftAvailable(db: Db, draftId: string): boolean {
  const email = db
    .prepare("SELECT account_id FROM email_compose_drafts WHERE id=? AND state<>'discarded'")
    .get(draftId) as { account_id: string } | undefined;
  if (email) return accountAvailable(db, email.account_id);
  return chatDraftAvailable(db, draftId) || recordAvailable(db, draftId);
}

function inboxAvailable(db: Db, params: URLSearchParams): boolean {
  const draft = params.get('draft');
  if (draft !== null && !draftAvailable(db, draft)) return false;
  const record = params.get('record');
  if (record !== null && !recordAvailable(db, record)) return false;
  const raw = params.get('group');
  if (raw === null) return true;
  const group = groupOf(raw);
  return !!group && groupAvailable(db, group);
}

function groupOf(raw: string): InboxConversationRef | null {
  try {
    const value = JSON.parse(raw) as Partial<InboxConversationRef> | null;
    const identity = value?.identity;
    if (
      !value ||
      typeof value.source !== 'string' ||
      typeof value.accountId !== 'string' ||
      !identity ||
      typeof identity.kind !== 'string' ||
      typeof identity.id !== 'string' ||
      !Object.hasOwn(INBOX_TABLE, value.source)
    )
      return null;
    return value as InboxConversationRef;
  } catch {
    return null;
  }
}

/** An Inbox conversation that still holds a message. */
function groupAvailable(db: Db, group: InboxConversationRef): boolean {
  if (!accountAvailable(db, group.accountId)) return false;
  return (
    db
      .prepare(
        `SELECT 1 FROM ${INBOX_TABLE[group.source]} m
         WHERE ${inboxGroupCondition(group)} AND ${inboxHeldWhere(group.source)} LIMIT 1`,
      )
      .get({ account: group.accountId, identity: group.identity.id }) !== undefined
  );
}

/** Whether `route` names what `scope` removes. */
function names(db: Db, route: Route, scope: LaunchLocationScope): boolean {
  const [family, first, second] = route.segments;
  if ('chatId' in scope) return family === 'ask' && first === scope.chatId;
  const records = [
    family === 'content' ? first : undefined,
    route.params.get('record') ?? undefined,
    route.params.get('threadRecord') ?? undefined,
    route.params.get('draft') ?? undefined,
    groupOf(route.params.get('group') ?? '')?.identity.id,
  ].filter((id): id is string => id !== undefined);
  if ('recordId' in scope) return records.includes(scope.recordId);
  const accountId = scope.accountId;
  if (route.params.get('account') === accountId) return true;
  if (groupOf(route.params.get('group') ?? '')?.accountId === accountId) return true;
  if (family === 'chat' && first === 'conversation' && second === accountId) return true;
  if (family === 'chat' && first === 'draft' && second !== undefined) records.push(second);
  return records.some((id) => ownedBy(db, id, accountId));
}

function ownedBy(db: Db, id: string, accountId: string): boolean {
  return (
    exists(db, 'SELECT 1 FROM source_records WHERE id=? AND account_id=?', id, accountId) ||
    exists(db, 'SELECT 1 FROM chat_drafts WHERE id=? AND account_id=?', id, accountId) ||
    exists(db, 'SELECT 1 FROM email_compose_drafts WHERE id=? AND account_id=?', id, accountId)
  );
}
