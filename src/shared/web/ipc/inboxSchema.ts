import { z } from 'zod';
import { INBOX_FEED_SOURCES } from '../sourceInspection';
import { FILTERED_VIEWS, INBOX_GROUP_SOURCES, INBOX_SORTS, INBOX_VIEWS } from '../inboxConversations';
const id = z.string().min(1).max(65_536);
const source = z.enum(INBOX_FEED_SOURCES);
const group = z.enum(['email', 'messaging']);
const timestamp = z.number().int().min(-8_640_000_000_000_000).max(8_640_000_000_000_000);
const dateBounds = z
  .object({ from: timestamp, before: timestamp })
  .strict()
  .refine(({ from, before }) => from < before, 'Date range must have a start before its end');
const scope = z
  .object({
    source: source.optional(),
    accountId: id.optional(),
    group: group.optional(),
    view: z.enum(INBOX_VIEWS).optional(),
    mode: z.enum(['standard', 'prioritized']).optional(),
    bucket: z.enum(['attention', 'caught-up', 'muted']).optional(),
    priorityWindow: z.union([z.literal('first'), z.object({ groupId: id }).strict()]).optional(),
    unread: z.boolean().optional(),
    sort: z.enum(INBOX_SORTS).optional(),
    contactId: id.optional(),
    favorites: z.literal(true).optional(),
    attachments: z.literal(true).optional(),
    dateBounds: dateBounds.optional(),
  })
  .strict()
  .refine((s) => !s.accountId || !!s.source, 'Account requires source')
  .refine((s) => !(s.group && s.source), 'Group and source are exclusive')
  .refine(
    (s) => !s.priorityWindow || (s.mode === 'prioritized' && s.bucket === 'attention'),
    'Group pages require Needs your attention',
  )
  .refine((s) => !s.bucket || s.mode === 'prioritized', 'Bucket requires Prioritized')
  .refine(
    // Starred alone may narrow to unread (move-unread-starred-to-filters D2); it keeps its one order.
    (s) => !s.view || !FILTERED_VIEWS.has(s.view) || (s.mode !== 'prioritized' && (!s.unread || s.view === 'starred')),
    'Filtered views have one order',
  )
  .refine(
    (s) => !s.sort || s.sort === 'newest' || !s.view || !FILTERED_VIEWS.has(s.view),
    'Filtered views have no Sort',
  )
  .refine((s) => s.sort !== 'unread' || !s.unread, 'Unread first is on All only')
  .refine(
    (s) => !(s.contactId || s.favorites) || !s.view || !FILTERED_VIEWS.has(s.view),
    'People is on All and Unread only',
  )
  .refine((s) => !(s.contactId && s.favorites), 'People is one Contact or Favorites')
  .refine((s) => !s.attachments || !s.view || !FILTERED_VIEWS.has(s.view), 'Attachments is on All and Unread only')
  .refine(
    (s) => !s.dateBounds || !s.view || !FILTERED_VIEWS.has(s.view) || s.view === 'starred',
    'View has no date range',
  )
  // All and Unread are keyed by `unread` (inboxConversationScopeKey), so an explicit view never contradicts it.
  .refine((s) => (s.view === 'unread' ? s.unread === true : s.view !== 'all' || !s.unread), 'View and unread disagree');
/** The done reads' scope (add-inbox-priorities D8): the list scope's source, account and Unread fields only. */
const doneScopeFields = {
  source: source.optional(),
  accountId: id.optional(),
  group: group.optional(),
  unread: z.boolean().optional(),
};
const doneScopeValid = (s: { source?: unknown; accountId?: unknown; group?: unknown }): boolean =>
  (!s.accountId || !!s.source) && !(s.group && s.source);
const choice = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('all') }).strict(),
  z.object({ kind: z.literal('group'), group }).strict(),
  z.object({ kind: z.literal('source'), source, accountId: id.nullable() }).strict(),
]);
const conversation = z
  .object({ source, accountId: id, identity: z.object({ kind: z.enum(['native', 'record']), id }).strict() })
  .strict();
const targetFields = { scope, recordId: id, conversation: conversation.optional(), context: z.boolean().optional() };
const targetValid = (t: z.infer<typeof target>) =>
  (!t.context || !!t.conversation) &&
  (!t.conversation ||
    ((!t.scope.source || t.scope.source === t.conversation.source) &&
      (!t.scope.accountId || t.scope.accountId === t.conversation.accountId) &&
      (!t.scope.group || (INBOX_GROUP_SOURCES[t.scope.group] as readonly string[]).includes(t.conversation.source))));
const target = z.object(targetFields).strict();
const pageSize = z.number().int().min(1).max(50);
export const INBOX_SCHEMA = {
  scope,
  conversation,
  choice,
  navigation: z
    .object({
      choice,
      filtersShown: z.boolean(),
      filtersRowShown: z.boolean(),
      explicitSort: z.boolean().optional(),
      sort: z.enum(INBOX_SORTS),
    })
    .strict(),
  /** A filtered list by source choice; a Starred cursor can exceed 4096 characters. */
  listPage: z.object({ choice, cursor: z.string().max(262_144).optional(), limit: pageSize.optional() }).strict(),
  /** Starred's list request: a list page, narrowed to the starred conversations with an unread message by `unread`. */
  starredPage: z
    .object({
      choice,
      cursor: z.string().max(262_144).optional(),
      limit: pageSize.optional(),
      unread: z.boolean().optional(),
      dateBounds: dateBounds.optional(),
    })
    .strict(),
  /** A Brief star on one conversation (a mail thread or record, or a chat conversation). */
  star: z.object({ conversation, starred: z.boolean() }).strict(),
  page: scope.safeExtend({
    countsOnly: z.literal(true).optional(),
    limit: pageSize,
    cursor: z.string().max(262_144).optional(),
  }),
  /** The done counts' scope (add-inbox-priorities D8). */
  priorityDoneScope: z.object(doneScopeFields).strict().refine(doneScopeValid, 'Invalid done scope'),
  /** One group's done conversations: a priority id or `always`, paged like the list. */
  priorityDonePage: z
    .object({ ...doneScopeFields, groupId: id, limit: pageSize, cursor: z.string().max(262_144).optional() })
    .strict()
    .refine(doneScopeValid, 'Invalid done scope'),
  target: target.refine(targetValid, 'Mismatched Inbox target'),
  chatHistory: z
    .object({
      ...targetFields,
      limit: pageSize,
      cursor: z.string().max(4096).optional(),
      direction: z.enum(['older', 'newer']).optional(),
      aroundId: id.optional(),
      parentId: id.optional(),
      ids: z.array(id).max(50).optional(),
    })
    .strict()
    .refine(targetValid, 'Mismatched Inbox target'),
  emailHistory: z
    .object({
      ...targetFields,
      cursor: z.string().max(262_144).optional(),
      direction: z.enum(['older', 'newer']).optional(),
      limit: pageSize,
      ids: z.array(id).max(50).optional(),
    })
    .strict()
    .refine(targetValid, 'Mismatched Inbox target'),
};
