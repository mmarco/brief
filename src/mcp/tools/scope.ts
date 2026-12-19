/** Canonical, resolved filters shared by Ask search and list_records. */
import type { Db } from '../../db/index';
import { resolveContactId } from '../../db/contacts/contactClustering';
import { formatLocal, resolveBounds } from './dates';
import { civilDateAt } from '../../shared/node/time';
import { replyThreadExists, threadExists } from '../../db/threads';
import {
  ContactGroupError,
  contactIdsOfPeopleScope,
  groupScopeName,
  listGroups,
  resolveContactGroup,
} from '../../db/contacts/contactGroups';
import type { MediaKind, RagRole } from '../../shared/web/ragSearch';
import type { RetrievalMetadata } from '../../shared/web/sourceRetrieval';
import type { RecordScope } from '../../db/recordListing';
import type { ListScope } from '../../db/_cursor';

export interface ToolScopeArgs {
  sources?: RetrievalMetadata['source'][] | undefined;
  from?: string | undefined;
  to?: string | undefined;
  contactId?: string | undefined;
  role?: RagRole | undefined;
  threadId?: string | undefined;
  mediaKind?: MediaKind | undefined;
  /** list_records and count_records only (add-ask-attention-filters). */
  replyThreadId?: string | undefined;
  inbox?: boolean | undefined;
  unread?: boolean | undefined;
  mentionsMe?: boolean | undefined;
  /** The user's group by name, or a relationship word (add-contact-management). */
  group?: string | undefined;
  relationship?: string | undefined;
}

/** The attention filters, whose `false` means "not given" (add-ask-attention-filters). */
const FLAGS = ['inbox', 'unread', 'mentionsMe'] as const;

/** The same object with every null member left out. */
export type WithoutNulls<T> = { [K in keyof T]: Exclude<T[K], null> };

/**
 * Null means "not given" (broaden-ask-tools): a model under a strict schema
 * sends null for every filter it does not want.
 */
export function withoutNulls<T extends object>(args: T): WithoutNulls<T> {
  return Object.fromEntries(Object.entries(args).filter(([, v]) => v !== null)) as WithoutNulls<T>;
}

/**
 * Values a model writes when it fills an ID filter it does not want
 * (2026-10-03: "-", "none", "null", "undefined", " "). No Contact or thread
 * ID Brief issues is one of them.
 */
const PLACEHOLDERS: ReadonlySet<string> = new Set(['', '-', 'none', 'null', 'undefined', 'any', 'all', '*']);

export const IGNORED_NOTE = 'Placeholder values are not filters: these arguments were left out.';

/**
 * Drops a placeholder `contactId`, `threadId` or `replyThreadId`, `role:
 * "any"` without a Contact, and an attention filter given as `false`, so a
 * model that fills every optional argument still gets an unscoped answer.
 * Returns the names it left out, for the result to echo (and for a cursor
 * continuation to tell an explicit `false` from an absent filter). A media
 * kind is never a placeholder: a given kind always narrows.
 */
export function dropPlaceholders<
  T extends {
    contactId?: string | undefined;
    threadId?: string | undefined;
    role?: string | undefined;
    group?: string | undefined;
    relationship?: string | undefined;
    replyThreadId?: string | undefined;
    inbox?: boolean | undefined;
    unread?: boolean | undefined;
    mentionsMe?: boolean | undefined;
  },
>(args: T): { args: T; ignored: string[] } {
  const out = { ...args };
  const ignored: string[] = [];
  if (out.contactId !== undefined && PLACEHOLDERS.has(out.contactId.trim().toLowerCase())) {
    delete out.contactId;
    ignored.push('contactId');
  }
  if (out.threadId !== undefined && PLACEHOLDERS.has(out.threadId.trim().toLowerCase())) {
    delete out.threadId;
    ignored.push('threadId');
  }
  if (out.replyThreadId !== undefined && PLACEHOLDERS.has(out.replyThreadId.trim().toLowerCase())) {
    delete out.replyThreadId;
    ignored.push('replyThreadId');
  }
  for (const name of ['group', 'relationship'] as const)
    if (out[name] !== undefined && PLACEHOLDERS.has(out[name]!.trim().toLowerCase())) {
      delete out[name];
      ignored.push(name);
    }
  for (const flag of FLAGS)
    if (out[flag] === false) {
      delete out[flag];
      ignored.push(flag);
    }
  if (out.role === 'any' && out.contactId === undefined && out.group === undefined && out.relationship === undefined) {
    delete out.role;
    ignored.push('role');
  }
  return { args: out, ignored };
}

/** What a result says about placeholders it left out, when it left any. */
export const ignoredFields = (ignored: readonly string[]): Record<string, unknown> =>
  ignored.length ? { ignored, ignoredNote: IGNORED_NOTE } : {};

export const UNKNOWN_THREAD = 'threadId: no such thread. Omit threadId, or take an ID from list_threads.';

export const UNKNOWN_REPLY_THREAD =
  'replyThreadId: no such Slack reply chain. Omit replyThreadId, or take it from a Slack record that search, list_records or get_record returned.';

/** An unknown group names itself and lists the user's groups, so the model can pick one or ask. */
export const UNKNOWN_GROUP = (db: Db, name: string): string => {
  const names = listGroups(db, { limit: 50 }).groups.map(groupScopeName);
  return `group: no group named "${name}". ${names.length ? `Contact Groups are: ${names.map((n) => `"${n}"`).join(', ')}.` : 'There are no Contact Groups.'} Omit group, or use one of these scope names.`;
};

export function toolGroupScope(db: Db, name: string): { name: string; scopeName: string } | { error: string } {
  try {
    const group = resolveContactGroup(db, name);
    return { name: group.name, scopeName: name.startsWith('Brief / ') ? name : groupScopeName(group) };
  } catch (error) {
    if (error instanceof ContactGroupError && error.code === 'ambiguous-group-name')
      return {
        error: `group: "${name}" is ambiguous. Use one of: ${error.choices.map((choice) => `"${choice}"`).join(', ')}.`,
      };
    if (error instanceof ContactGroupError && error.code === 'group-not-found')
      return { error: UNKNOWN_GROUP(db, name) };
    throw error;
  }
}

/** What a result says when a group or relationship names nobody (add-contact-management). */
export function peopleScopeNote(db: Db, scope: ListScope | undefined): { peopleNote?: string } {
  if (!scope || (scope.group === undefined && scope.relationship === undefined)) return {};
  if (contactIdsOfPeopleScope(db, scope).length) return {};
  if (scope.relationship !== undefined && scope.group === undefined)
    return { peopleNote: `No Contact has the relationship "${scope.relationship}"; nothing to list.` };
  return {
    peopleNote:
      scope.relationship !== undefined
        ? `No member of "${scope.group}" has the relationship "${scope.relationship}"; nothing to list.`
        : `The group "${scope.group}" has no members; nothing to list.`,
  };
}

export const UNKNOWN_CONTACT = (verb: 'search' | 'list' | 'count') =>
  `contactId: no such Contact. Omit contactId to ${verb} every record, or take an ID from find_people.`;

/** Ask follows the same 30 local dates as Inbox. */
export const ASK_UNREAD_DEFAULT_DAYS = 30;

/** Local midnight, in the Mac's zone, of the first eligible date. */
export function defaultUnreadFrom(now: number, zone: string): string {
  const today = Date.parse(`${civilDateAt(now, zone)}T00:00:00Z`);
  return new Date(today - (ASK_UNREAD_DEFAULT_DAYS - 1) * 86_400_000).toISOString().slice(0, 10);
}

/** What a result says about the default unread window when the scope used it (nothing otherwise). */
export function windowFields(scope: ListScope, zone: string): { scope: Record<string, unknown>; windowNote?: string } {
  const { defaultWindow, unreadDay: _day, ...shown } = scope;
  if (scope.unread && !defaultWindow)
    return {
      scope: shown,
      windowNote: 'Unread status covers only the last 30 days. The requested range is limited to those dates.',
    };
  if (!defaultWindow || scope.from === undefined) return { scope: shown };
  const from = formatLocal(scope.from, zone).slice(0, 10);
  return {
    scope: { ...shown, window: { from, default: true, days: ASK_UNREAD_DEFAULT_DAYS } },
    windowNote: `unread used Ask's default window, the last ${ASK_UNREAD_DEFAULT_DAYS} days (since ${from}). Say in your answer that only the last ${ASK_UNREAD_DEFAULT_DAYS} days were included. Older content can be searched without the unread filter.`,
  };
}

export function resolveToolScope(
  db: Db,
  args: ToolScopeArgs,
  zone: string,
  verb: 'search' | 'list' | 'count' = 'search',
  now: number = Date.now(),
): ListScope | { error: string } | undefined {
  // Caller dates can only narrow the read window.
  const defaultWindow = args.unread === true && args.from === undefined && args.to === undefined;
  const bounds = resolveBounds(defaultWindow ? { from: defaultUnreadFrom(now, zone) } : args, zone);
  if ('error' in bounds) return bounds;
  if (args.role && !args.contactId && args.group === undefined && args.relationship === undefined)
    return { error: 'role: needs a contactId, group or relationship; omit role to include every party' };
  const scope: ListScope = { ...bounds };
  if (args.sources?.length) scope.sources = [...new Set(args.sources)].sort();
  if (args.contactId) {
    const contactId = resolveContactId(db, args.contactId);
    if (!db.prepare('SELECT 1 FROM contacts WHERE id=?').get(contactId)) return { error: UNKNOWN_CONTACT(verb) };
    scope.contactId = contactId;
    scope.role = args.role ?? 'any';
  }
  if (args.group !== undefined) {
    const group = toolGroupScope(db, args.group);
    if ('error' in group) return group;
    scope.group = group.scopeName;
  }
  if (args.relationship !== undefined) {
    const word = args.relationship.trim().replace(/\s+/g, ' ').toLowerCase();
    if (!word) return { error: 'relationship: give a word such as "manager" or "sister", or omit it.' };
    scope.relationship = word;
  }
  if (!args.contactId && (scope.group !== undefined || scope.relationship !== undefined))
    scope.role = args.role ?? 'any';
  if (args.threadId) {
    if (!threadExists(db, args.threadId)) return { error: UNKNOWN_THREAD };
    scope.threadKey = args.threadId;
  }
  if (args.mediaKind) scope.mediaKind = args.mediaKind;
  if (args.replyThreadId) {
    if (!replyThreadExists(db, args.replyThreadId)) return { error: UNKNOWN_REPLY_THREAD };
    scope.replyThreadKey = args.replyThreadId;
  }
  // `unread` implies `inbox`: the effective scope shows both.
  if (args.inbox || args.unread) scope.inbox = true;
  if (args.unread) {
    scope.unread = true;
    const from = defaultUnreadFrom(now, zone);
    const to = new Date(Date.parse(from + 'T00:00:00Z') + ASK_UNREAD_DEFAULT_DAYS * 86400000)
      .toISOString()
      .slice(0, 10);
    const active = resolveBounds({ from, to }, zone);
    if ('error' in active) return active;
    scope.unreadDay = zone + '/' + from;
    if (scope.from === undefined || scope.from < active.from!) {
      scope.from = active.from!;
      scope.allDayFrom = active.allDayFrom!;
    }
    if (scope.to === undefined || scope.to > active.to!) {
      scope.to = active.to!;
      scope.allDayTo = active.allDayTo!;
    }
    if (scope.to < scope.from) {
      scope.to = scope.from;
      scope.allDayTo = scope.allDayFrom!;
    }
  }
  if (args.mentionsMe) scope.mentionsMe = true;
  if (defaultWindow) scope.defaultWindow = true;
  return Object.keys(scope).length ? scope : undefined;
}

/**
 * A resolved tool scope as the record readers take it (recordListing.ts).
 * The effective dates and unreadDay keep subsequent pages inside the same local read window.
 */
export function recordScopeOf(scope: ListScope): RecordScope {
  const { contactId, role, group, relationship, defaultWindow: _shownOnly, ...rest } = scope;
  return {
    ...rest,
    ...(contactId ? { participant: { contactId, role: role ?? 'any' } } : {}),
    ...(group !== undefined || relationship !== undefined
      ? {
          people: {
            ...(group !== undefined ? { group } : {}),
            ...(relationship !== undefined ? { relationship } : {}),
            ...(!contactId ? { role: role ?? 'any' } : {}),
          },
        }
      : {}),
  };
}
