import { expect, it } from 'vitest';
import { INBOX_SCHEMA } from './ipc/inboxSchema';
import {
  FILTERED_VIEWS,
  INBOX_GROUP_SOURCES,
  INBOX_VIEW_PATHS,
  activeFilterCount,
  inboxChoiceFromParams,
  inboxChoiceKey,
  inboxChoiceScope,
  inboxChoiceSources,
  inboxChoiceToParams,
  inboxGroupOf,
  inboxFilterParams,
  setInboxFilterParams,
  withInboxFilterParams,
  type InboxSourceChoice,
} from './inboxConversations';
import { INBOX_FEED_SOURCES } from './sourceInspection';
it('strictly validates grouped scope, page bounds and target identities', () => {
  expect(
    INBOX_SCHEMA.page.safeParse({ limit: 50, source: 'slack', accountId: 'a', mode: 'prioritized', bucket: 'muted' })
      .success,
  ).toBe(true);
  for (const request of [
    { limit: 51 },
    { limit: 0 },
    { limit: 2, source: 'obsidian' },
    { limit: 2, accountId: 'a' },
    { limit: 2, bucket: 'muted' },
    { limit: 2, unexpected: true },
  ])
    expect(INBOX_SCHEMA.page.safeParse(request).success).toBe(false);
  const conversation = { source: 'slack', accountId: 'a', identity: { kind: 'native', id: 'C1' } };
  expect(
    INBOX_SCHEMA.target.safeParse({ scope: { source: 'slack', accountId: 'a' }, recordId: 'r', conversation }).success,
  ).toBe(true);
  expect(
    INBOX_SCHEMA.target.safeParse({ scope: { source: 'slack', accountId: 'b' }, recordId: 'r', conversation }).success,
  ).toBe(false);
  expect(INBOX_SCHEMA.target.safeParse({ scope: {}, recordId: 'r', context: true }).success).toBe(false);
  expect(
    INBOX_SCHEMA.target.safeParse({
      scope: {},
      recordId: 'r',
      conversation: { ...conversation, identity: { kind: 'subject', id: 'same' } },
    }).success,
  ).toBe(false);
  expect(
    INBOX_SCHEMA.emailHistory.safeParse({ scope: {}, recordId: 'r', limit: 50, ids: Array(51).fill('r') }).success,
  ).toBe(false);
});
it('derives Email only and Messaging only from the source descriptors, every Inbox source in exactly one', () => {
  expect([...INBOX_GROUP_SOURCES.email].sort()).toEqual(['apple-mail', 'gmail', 'outlook-mail']);
  expect([...INBOX_GROUP_SOURCES.messaging].sort()).toEqual(['imessage', 'slack', 'teams', 'whatsapp']);
  for (const source of INBOX_FEED_SOURCES) expect(INBOX_GROUP_SOURCES[inboxGroupOf(source)]).toContain(source);
});
it('round-trips a choice through URL params and keys each shape apart', () => {
  const choices: InboxSourceChoice[] = [
    { kind: 'all' },
    { kind: 'group', group: 'email' },
    { kind: 'group', group: 'messaging' },
    { kind: 'source', source: 'slack', accountId: null },
    { kind: 'source', source: 'slack', accountId: 'acct-1' },
  ];
  for (const choice of choices) {
    const params = new URLSearchParams(inboxChoiceToParams(choice));
    expect(inboxChoiceFromParams(params) ?? { kind: 'all' }).toEqual(choice);
  }
  expect(new Set(choices.map(inboxChoiceKey)).size).toBe(choices.length);
  expect(inboxChoiceFromParams(new URLSearchParams('only=spam'))).toBeNull();
  // `group` is the selected conversation (part B A3), never Email/Messaging only.
  expect(inboxChoiceFromParams(new URLSearchParams('group=email'))).toBeNull();
  expect(inboxChoiceFromParams(new URLSearchParams('source=whatsapp&group=%5B%22x%22%5D'))).toEqual({
    kind: 'source',
    source: 'whatsapp',
    accountId: null,
  });
  expect(inboxChoiceFromParams(new URLSearchParams('source=all'))).toEqual({ kind: 'all' });
  expect(inboxChoiceFromParams(new URLSearchParams('source=obsidian'))).toBeNull();
  expect(inboxChoiceFromParams(new URLSearchParams('account=a'))).toBeNull();
  expect(inboxChoiceSources({ kind: 'group', group: 'email' })).toEqual(INBOX_GROUP_SOURCES.email);
  expect(inboxChoiceScope({ kind: 'source', source: 'gmail', accountId: null })).toEqual({ source: 'gmail' });
  expect(INBOX_VIEW_PATHS).toEqual({
    all: '/inbox',
    unread: '/inbox/unread',
    threads: '/inbox/threads',
    starred: '/inbox/starred',
    drafts: '/inbox/drafts',
    sent: '/inbox/sent',
  });
  expect([...FILTERED_VIEWS].sort()).toEqual(['drafts', 'sent', 'starred', 'threads']);
});
it('accepts a group or a source, never both, and keeps filtered views out of Prioritized and Unread', () => {
  expect(INBOX_SCHEMA.page.safeParse({ limit: 25, group: 'email', view: 'starred' }).success).toBe(true);
  expect(INBOX_SCHEMA.page.safeParse({ limit: 25, view: 'unread', unread: true }).success).toBe(true);
  expect(INBOX_SCHEMA.page.safeParse({ limit: 25, view: 'all', unread: false }).success).toBe(true);
  for (const request of [
    { limit: 25, group: 'email', source: 'gmail' },
    { limit: 25, group: 'calendar' },
    { limit: 25, view: 'starred', mode: 'prioritized' },
    { limit: 25, view: 'sent', unread: true },
    { limit: 25, view: 'later' },
    // `view` and `unread` never disagree: Unread is `unread: true`, All is not.
    { limit: 25, view: 'unread' },
    { limit: 25, view: 'unread', unread: false },
    { limit: 25, view: 'all', unread: true },
  ])
    expect(INBOX_SCHEMA.page.safeParse(request).success).toBe(false);
  const conversation = { source: 'slack', accountId: 'a', identity: { kind: 'native', id: 'C1' } };
  expect(INBOX_SCHEMA.target.safeParse({ scope: { group: 'email' }, recordId: 'r', conversation }).success).toBe(false);
  expect(INBOX_SCHEMA.target.safeParse({ scope: { group: 'messaging' }, recordId: 'r', conversation }).success).toBe(
    true,
  );
  expect(INBOX_SCHEMA.choice.safeParse({ kind: 'source', source: 'gmail' }).success).toBe(false); // accountId is explicit
  expect(INBOX_SCHEMA.listPage.safeParse({ choice: { kind: 'all' }, limit: 51 }).success).toBe(false);
  // A Starred cursor can exceed 4096 characters (ruling K1).
  expect(INBOX_SCHEMA.listPage.safeParse({ choice: { kind: 'all' }, cursor: 'c'.repeat(8192) }).success).toBe(true);
  expect(
    INBOX_SCHEMA.navigation.safeParse({
      choice: { kind: 'group', group: 'messaging' },
      filtersShown: true,
      filtersRowShown: true,
      sort: 'newest',
    }).success,
  ).toBe(true);
});

// Value: protects=the People and Attachments filters round-trip through an Inbox address, so InboxPage and InboxNav
// agree (harmonize-inbox-view-controls D10); fails_when=a filter is lost, an empty or other value is read as a filter,
// or other parameters change; why_new=8.5; seam=none
it('reads and writes the People and Attachments filters of an Inbox address', () => {
  expect(inboxFilterParams(new URLSearchParams('only=email&contact=c1&attachments=1'))).toEqual({
    contactId: 'c1',
    attachments: true,
  });
  expect(inboxFilterParams(new URLSearchParams('contact=&attachments=yes'))).toEqual({});
  expect(inboxFilterParams(new URLSearchParams(`contact=${'x'.repeat(1025)}`))).toEqual({});
  expect(withInboxFilterParams('/inbox/unread', { contactId: 'c 1' })).toBe('/inbox/unread?contact=c+1');
  expect(withInboxFilterParams('/inbox?only=email&contact=old', { contactId: 'c1', attachments: true })).toBe(
    '/inbox?only=email&contact=c1&attachments=1',
  );
  expect(withInboxFilterParams('/inbox?contact=c1&attachments=1', {})).toBe('/inbox');
  const address = withInboxFilterParams('/inbox?source=gmail', { contactId: 'c1', attachments: true });
  expect(inboxFilterParams(new URLSearchParams(address.split('?')[1]))).toEqual({ contactId: 'c1', attachments: true });
});

// Value: protects=Favorites is a People choice in the address (`people=favorites`), exclusive with one Contact, and an
// address that names both sends only the Contact (compact-inbox-density-and-controls D5, Review Focus 3);
// fails_when=Favorites is lost, both reach the read, or the Filters count counts People twice; why_new=3.1; seam=none
it('reads and writes Favorites as a People choice, with a Contact winning over it', () => {
  expect(inboxFilterParams(new URLSearchParams('people=favorites'))).toEqual({ favorites: true });
  expect(inboxFilterParams(new URLSearchParams('people=favorites&contact=c1'))).toEqual({ contactId: 'c1' });
  expect(inboxFilterParams(new URLSearchParams('people=everyone'))).toEqual({});
  const params = setInboxFilterParams(new URLSearchParams('only=email&contact=c1'), { favorites: true });
  expect(params.get('people')).toBe('favorites');
  expect(params.has('contact')).toBe(false);
  expect(params.get('only')).toBe('email');
  expect(withInboxFilterParams('/inbox?people=favorites', { contactId: 'c1' })).toBe('/inbox?contact=c1');
  expect(withInboxFilterParams('/inbox?people=favorites&attachments=1', {})).toBe('/inbox');
  expect(activeFilterCount({ kind: 'all' }, { favorites: true, attachments: true })).toBe(2);
  expect(activeFilterCount({ kind: 'group', group: 'email' }, { contactId: 'c1' })).toBe(2);
  expect(activeFilterCount({ kind: 'all' }, {})).toBe(0);
});

// Value: protects=Starred narrowed to unread is a valid request (move-unread-starred-to-filters D2), on the grouped
// scope and on the Starred list request, while Starred keeps one order; fails_when=`unread` on Starred is refused, or
// Prioritized, Sort or another filtered view's `unread` is accepted; why_new=move-unread-starred-to-filters 2.1
it('accepts unread on Starred only, and still refuses Prioritized on Starred', () => {
  expect(INBOX_SCHEMA.page.safeParse({ limit: 25, view: 'starred', unread: true }).success).toBe(true);
  expect(INBOX_SCHEMA.page.safeParse({ limit: 25, view: 'starred', unread: false }).success).toBe(true);
  expect(INBOX_SCHEMA.page.safeParse({ limit: 25, view: 'starred', unread: true, mode: 'prioritized' }).success).toBe(
    false,
  );
  expect(INBOX_SCHEMA.page.safeParse({ limit: 25, view: 'starred', mode: 'prioritized' }).success).toBe(false);
  expect(INBOX_SCHEMA.page.safeParse({ limit: 25, view: 'starred', unread: true, sort: 'oldest' }).success).toBe(false);
  for (const view of ['threads', 'drafts', 'sent'] as const)
    expect(INBOX_SCHEMA.page.safeParse({ limit: 25, view, unread: true }).success).toBe(false);
  expect(INBOX_SCHEMA.starredPage.safeParse({ choice: { kind: 'all' }, unread: true }).success).toBe(true);
  expect(INBOX_SCHEMA.starredPage.safeParse({ choice: { kind: 'all' } }).success).toBe(true);
  expect(INBOX_SCHEMA.starredPage.safeParse({ choice: { kind: 'all' }, unread: 'yes' }).success).toBe(false);
  // Drafts and Sent take no unread flag.
  expect(INBOX_SCHEMA.listPage.safeParse({ choice: { kind: 'all' }, unread: true }).success).toBe(false);
});

// Value: protects=main refuses a scope that names Favorites and a Contact, and Favorites outside All and Unread, with
// the People message (D5); fails_when=both narrowings reach the read or Favorites reaches Starred;
// why_new=compact-inbox-density-and-controls 3.1; seam=none
it('accepts Favorites on All and Unread only and never together with a Contact', () => {
  expect(INBOX_SCHEMA.page.safeParse({ limit: 25, favorites: true }).success).toBe(true);
  expect(INBOX_SCHEMA.page.safeParse({ limit: 25, view: 'unread', unread: true, favorites: true }).success).toBe(true);
  expect(INBOX_SCHEMA.page.safeParse({ limit: 25, favorites: true, contactId: 'c1' }).success).toBe(false);
  expect(INBOX_SCHEMA.page.safeParse({ limit: 25, favorites: false }).success).toBe(false);
  const starred = INBOX_SCHEMA.page.safeParse({ limit: 25, view: 'starred', favorites: true });
  expect(starred.success).toBe(false);
  expect(starred.error?.issues.map((issue) => issue.message)).toContain('People is on All and Unread only');
});
