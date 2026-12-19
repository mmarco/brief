import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { chatFavoriteState } from './chatTargetState';
import { setChatFavorite } from './chatLocalState';
import { conversationFavoriteTarget, listChatFavorites, setChatConversationStar } from './chatFavorites';
import { slackHarness, slackMessage, catalogEntry, party } from '../testing/slack';
import { commitTeamsPage, teamsTestMessage } from '../testing/teams';
let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
it('resolves redirected Contact favorites once, preserves retained conversations and never retargets unavailable ones', () => {
  db.prepare(
    "INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('old','Old',1,1),('new','Current',1,1)",
  ).run();
  setChatFavorite(db, { kind: 'contact', contactId: 'old' }, true, 1);
  setChatFavorite(db, { kind: 'contact', contactId: 'new' }, true, 2);
  db.prepare("INSERT INTO contact_id_redirects VALUES('old','new',3)").run();
  let favorites = listChatFavorites(db, {});
  expect(favorites.total).toBe(1);
  expect(favorites.items[0]?.label).toBe('Current');
  setChatFavorite(db, { kind: 'contact', contactId: 'old' }, false, 4);
  expect(listChatFavorites(db, {}).total).toBe(0);
  const r = seedRecord(db, 'imessage', 'm');
  const ref = { source: 'imessage' as const, accountId: r.account_id, nativeConversationId: 'chat' };
  setChatFavorite(db, { kind: 'conversation', conversation: ref }, true, 5);
  favorites = listChatFavorites(db, {});
  expect(favorites.items[0]?.available).toBe(true);
  db.prepare('DELETE FROM imessage_chats WHERE account_id=?').run(r.account_id);
  favorites = listChatFavorites(db, {});
  expect(favorites.items[0]?.available).toBe(false);
  expect(favorites.items[0]?.target).toEqual({ kind: 'conversation', conversation: ref });
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(r.account_id);
  expect(listChatFavorites(db, {}).total).toBe(0);
});
it('keeps Search Favorites for distinct Contacts and follows a Contact redirect', () => {
  db.prepare(
    "INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('old','Dan',1,1),('new','Dan Sopel',1,1),('other','Daniel',1,1)",
  ).run();
  const old = { kind: 'search' as const, query: 'budget', contactId: 'old' };
  const other = { ...old, contactId: 'other' };
  setChatFavorite(db, old, true, 1);
  setChatFavorite(db, other, true, 2);
  db.prepare("INSERT INTO contact_id_redirects VALUES('old','new',3)").run();
  const targets = listChatFavorites(db, {}).items.map(({ target }) => target);
  expect(targets).toEqual(expect.arrayContaining([{ ...old, contactId: 'new' }, other]));
  expect(chatFavoriteState(db, { ...old, contactId: 'new' })).toBe(true);
  setChatFavorite(db, { ...old, contactId: 'new' }, false, 4);
  expect(listChatFavorites(db, {}).items.map(({ target }) => target)).toEqual([other]);
});

it('filters only conversation favorites by selected accounts, leaving Contact and existing Search app-wide', () => {
  const a = seedRecord(db, 'imessage', 'a'),
    b = seedRecord(db, 'whatsapp', 'b');
  setChatFavorite(
    db,
    {
      kind: 'conversation',
      conversation: { source: 'imessage', accountId: a.account_id, nativeConversationId: 'chat' },
    },
    true,
    1,
  );
  setChatFavorite(
    db,
    {
      kind: 'conversation',
      conversation: { source: 'whatsapp', accountId: b.account_id, nativeConversationId: '14155552671@s.whatsapp.net' },
    },
    true,
    2,
  );
  db.prepare("INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('contact','Anna',1,1)").run();
  setChatFavorite(db, { kind: 'contact', contactId: 'contact' }, true, 3);
  setChatFavorite(db, { kind: 'search', query: 'current main query' }, true, 4);
  expect(listChatFavorites(db, { scope: { sources: [], accountIds: [] } }).items.map((f) => f.target.kind)).toEqual([
    'contact',
    'search',
  ]);
  const selected = listChatFavorites(db, { scope: { sources: ['imessage'], accountIds: [a.account_id] }, limit: 1 });
  expect(selected.total).toBe(3);
  expect(() =>
    listChatFavorites(db, { scope: { sources: ['whatsapp'], accountIds: [] }, cursor: selected.nextCursor! }),
  ).toThrow('invalid-chat-cursor');
});
it('uses the latest explicit Contact favorite choice when older choices are redirected into it', () => {
  db.prepare("INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('current','Current',1,1)").run();
  const target = { kind: 'contact', contactId: 'current' } as const;
  setChatFavorite(db, target, true, 1);
  const mergeOptOut = (id: string, chosenAt: number) => {
    db.prepare('INSERT INTO contact_favorite_opt_outs VALUES(?,?)').run(id, chosenAt);
    db.prepare("INSERT INTO contact_id_redirects VALUES(?,'current',5)").run(id);
  };
  mergeOptOut('first-alias', 3);
  expect(listChatFavorites(db, {}).items).toEqual([]);
  setChatFavorite(db, target, true, 6);
  mergeOptOut('second-alias', 4);
  expect(listChatFavorites(db, {}).items).toMatchObject([{ target }]);
  mergeOptOut('same-time-alias', 6);
  expect(listChatFavorites(db, {}).items).toEqual([]);
});
it('follows real Contact merge and split decisions without moving a favorite to an unrelated identity', async () => {
  const { CONTACT_TARGET, stepContactProjection, contactProjectionStatus } =
    await import('../contacts/contactProjection');
  const { projectionStatus } = await import('../source/sourceProjection');
  const { mergeContacts, splitContactIdentity } = await import('../contacts/contactDecisions');
  await stepContactProjection(db, 'US');
  seedRecord(db, 'gmail', 'left', {
    edit: (p) => {
      if (p.source === 'gmail')
        p.participants = [{ role: 'sender', kind: 'email', value: 'left@work.test', name: 'Left Person' }];
    },
  });
  seedRecord(db, 'gmail', 'right', {
    edit: (p) => {
      if (p.source === 'gmail')
        p.participants = [{ role: 'sender', kind: 'email', value: 'right@home.test', name: 'Right Person' }];
    },
  });
  for (let i = 0; i < 40; i++) {
    await stepContactProjection(db, 'US');
    if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) break;
  }
  const of = (email: string) =>
    db.prepare('SELECT contact_id FROM contact_identities WHERE identity_value=?').pluck().get(email) as string;
  const left = of('left@work.test'),
    right = of('right@home.test');
  expect(left).not.toBe(right);
  setChatFavorite(db, { kind: 'contact', contactId: left }, true, 1);
  setChatFavorite(db, { kind: 'contact', contactId: right }, true, 2);
  const survivor = mergeContacts(db, left, right, 3);
  let page = listChatFavorites(db, {});
  expect(page.total).toBe(1);
  expect(page.items[0]?.target).toEqual({ kind: 'contact', contactId: survivor });
  const moved = splitContactIdentity(db, survivor, { kind: 'email', value: 'right@home.test' }, 4);
  expect(moved).not.toBe(survivor);
  page = listChatFavorites(db, {});
  expect(page.items.every((f) => f.target.kind === 'contact' && f.target.contactId === survivor)).toBe(true);
});

it('combines native stars and local shortcuts by full target identity; Remove favorite removes both origins in Brief', async () => {
  const h = slackHarness([catalogEntry('C1', 'channel', { starred: true, muted: true })], db),
    ref = { source: 'slack' as const, accountId: h.account, nativeConversationId: 'C1' };
  const { removeChatFavorite } = await import('./chatLocalState');
  let favorites = listChatFavorites(db, {});
  expect(favorites.items).toHaveLength(1);
  expect(favorites.items[0]).toMatchObject({ origins: ['provider'], createdAt: null, mute: { state: 'permanent' } });
  expect(favorites.items[0]?.localId).toBeUndefined();
  setChatFavorite(db, { kind: 'conversation', conversation: ref }, true, 1);
  favorites = listChatFavorites(db, {});
  expect(favorites.items).toHaveLength(1);
  expect(favorites.items[0]?.origins).toEqual(['local', 'provider']);
  const key = favorites.items[0]!.id;
  // chat-favorites "Imported and local origins overlap": no shortcut remains, and Slack keeps its star.
  removeChatFavorite(db, favorites.items[0]!.localId!, 4);
  expect(listChatFavorites(db, {}).items).toEqual([]);
  expect(db.prepare('SELECT starred FROM slack_conversations WHERE account_id=?').pluck().get(h.account)).toBe(1);
  setChatFavorite(db, { kind: 'conversation', conversation: ref }, true, 2);
  expect(listChatFavorites(db, {}).items[0]).toMatchObject({ id: key, origins: ['local', 'provider'] });
  db.prepare('UPDATE slack_conversations SET starred=0 WHERE account_id=?').run(h.account);
  expect(listChatFavorites(db, {}).items[0]?.origins).toEqual(['local']);
  db.prepare("UPDATE source_connections SET enabled=0,phase='idle' WHERE account_id=?").run(h.account);
  expect(listChatFavorites(db, {}).total).toBe(1);
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(h.account);
  expect(listChatFavorites(db, {}).total).toBe(0);
});

it('pages after origin deduplication and keeps native IDs separate across accounts, invalidating old generations', async () => {
  const h = slackHarness(
    Array.from({ length: 58 }, (_, i) =>
      catalogEntry(`C${i}`, 'channel', { starred: true, name: `Name ${String(i).padStart(3, '0')}` }),
    ),
    db,
  );
  const { activateSlack } = await import('../slack/slackAccounts'),
    { upsertSlackCatalog } = await import('../slack/slackConversations');
  const other = activateSlack(db, {
    teamId: 'TSECOND',
    userId: 'UOTHER',
    teamName: 'Other',
    teamUrl: 'https://other.slack.com',
    enterpriseId: null,
    windowDays: 365,
    now: 1,
  });
  upsertSlackCatalog(db, other.id, [catalogEntry('C0', 'channel', { starred: true, name: 'Name 000' })], 1);
  const scope = { sources: ['slack' as const], accountIds: [] };
  const first = listChatFavorites(db, { scope }),
    second = listChatFavorites(db, { scope, cursor: first.nextCursor! });
  expect(first.items).toHaveLength(50);
  expect(second.items).toHaveLength(9);
  expect(new Set([...first.items, ...second.items].map((r) => r.id)).size).toBe(59);
  expect(
    first.items.filter((r) => r.target.kind === 'conversation' && r.target.conversation.nativeConversationId === 'C0'),
  ).toHaveLength(2);
  setChatFavorite(
    db,
    { kind: 'conversation', conversation: { source: 'slack', accountId: h.account, nativeConversationId: 'C57' } },
    true,
    2,
  );
  expect(listChatFavorites(db, { scope }).total).toBe(59);
  expect(() => listChatFavorites(db, { scope, cursor: first.nextCursor! })).toThrow('chat-cursor-stale');
  db.prepare('UPDATE slack_conversations SET starred=0 WHERE account_id=?').run(h.account);
  expect(listChatFavorites(db, { scope }).total).toBe(2);
});

it('lists old, recent and no-history conversation favorites together before paging', () => {
  const now = Date.UTC(2026, 9, 6, 12),
    twoYearsAgo = Date.UTC(2024, 9, 6, 12);
  const h = slackHarness([catalogEntry('CCATALOG', 'channel', { starred: true, name: 'catalog-only' })], db);
  const old = seedRecord(db, 'imessage', 'old-favorite', {
    edit: (p) => {
      p.timestamp = twoYearsAgo;
      if (p.source === 'imessage') p.chatKey = 'old';
    },
  });
  const recent = seedRecord(db, 'whatsapp', 'recent-favorite', {
    edit: (p) => {
      p.timestamp = now;
      if (p.source === 'whatsapp') p.chatKey = 'recent@s.whatsapp.net';
    },
  });
  setChatFavorite(
    db,
    {
      kind: 'conversation',
      conversation: { source: 'imessage', accountId: old.account_id, nativeConversationId: 'old' },
    },
    true,
    now,
  );
  setChatFavorite(
    db,
    {
      kind: 'conversation',
      conversation: { source: 'whatsapp', accountId: recent.account_id, nativeConversationId: 'recent@s.whatsapp.net' },
    },
    true,
    now,
  );
  const page = listChatFavorites(db, {});
  expect(Object.keys(page).sort()).toEqual(['items', 'nextCursor', 'total']);
  expect(page.total).toBe(3);
  expect(page.nextCursor).toBeNull();
  expect(
    page.items
      .map((f) => (f.target.kind === 'conversation' ? f.target.conversation.nativeConversationId : null))
      .sort(),
  ).toEqual(['CCATALOG', 'old', 'recent@s.whatsapp.net']);
  expect(page.items.find((f) => f.origins?.includes('provider'))).toMatchObject({
    label: 'catalog-only',
    conversationKind: 'channel',
    target: { conversation: { accountId: h.account } },
  });
  expect(page.items.every((f) => !('newest' in f))).toBe(true);
});

it('pages 120 favorites 50 at a time, alphabetically, reaching each once', () => {
  slackHarness(
    Array.from({ length: 120 }, (_, i) =>
      catalogEntry(`C${i}`, 'channel', { starred: true, name: `Name ${String(119 - i).padStart(3, '0')}` }),
    ),
    db,
  );
  const scope = { sources: ['slack' as const], accountIds: [] };
  const first = listChatFavorites(db, { scope }),
    second = listChatFavorites(db, { scope, cursor: first.nextCursor! }),
    third = listChatFavorites(db, { scope, cursor: second.nextCursor! });
  expect([first, second, third].map((p) => p.items.length)).toEqual([50, 50, 20]);
  expect([first, second, third].map((p) => p.total)).toEqual([120, 120, 120]);
  expect(third.nextCursor).toBeNull();
  const labels = [...first.items, ...second.items, ...third.items].map((f) => f.label);
  expect(new Set(labels).size).toBe(120);
  expect(labels).toEqual(Array.from({ length: 120 }, (_, i) => `Name ${String(i).padStart(3, '0')}`));
  expect(listChatFavorites(db, { scope }).items.map((f) => f.id)).toEqual(first.items.map((f) => f.id));
  expect(db.prepare('SELECT sum(starred) FROM slack_conversations').pluck().get()).toBe(120);
  expect(db.prepare('SELECT count(*) FROM chat_favorites').pluck().get()).toBe(0);
});

it('time passing does not change the listed favorites', () => {
  const now = Date.UTC(2026, 9, 6, 12);
  const h = slackHarness(
    ['CNEW', 'COLD'].map((id) => catalogEntry(id, 'channel', { starred: true, name: id })),
    db,
  );
  const ts = (at: number) => `${Math.floor(at / 1000)}.000000`;
  h.send([
    slackMessage({ conversation: 'CNEW', ts: ts(now), from: party('U1') }),
    slackMessage({ conversation: 'COLD', ts: ts(now - 200 * 86_400_000), from: party('U1') }),
  ]);
  setChatFavorite(db, { kind: 'search', query: 'saved query' }, true, now);
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(now);
    const before = listChatFavorites(db, {});
    vi.setSystemTime(now + 400 * 86_400_000);
    const after = listChatFavorites(db, {});
    expect(before.total).toBe(3);
    expect(after.items.map((f) => f.id)).toEqual(before.items.map((f) => f.id));
    expect(after.nextCursor).toBe(before.nextCursor);
  } finally {
    vi.useRealTimers();
  }
});

it('Contact favorites inherit attention while explicit overrides and conversation shortcuts remain independent', async () => {
  const { createContact } = await import('../contacts/contactShares');
  const { setContactAttention } = await import('../contacts/contactProfiles');
  const { contactAttentionOf } = await import('../contacts/contactGroups');
  const { mergeContacts } = await import('../contacts/contactDecisions');
  const id = createContact(db, { name: 'Ana' }, 1),
    other = createContact(db, { name: 'Other' }, 2);
  setChatFavorite(db, { kind: 'contact', contactId: other }, true, 3);
  const survivor = mergeContacts(db, id, other, 4);
  expect(contactAttentionOf(db, [survivor]).get(survivor)!.level).toBe('always');
  setContactAttention(db, survivor, 'never', 5);
  setChatFavorite(db, { kind: 'contact', contactId: survivor }, false, 6);
  expect(contactAttentionOf(db, [survivor]).get(survivor)!.level).toBe('never');
  setContactAttention(db, survivor, null, 7);
  expect(contactAttentionOf(db, [survivor]).get(survivor)!.level).toBe('priorities');
  const h = slackHarness([catalogEntry('C1', 'channel', { starred: true })], db);
  setChatFavorite(
    db,
    { kind: 'conversation', conversation: { source: 'slack', accountId: h.account, nativeConversationId: 'C1' } },
    true,
    8,
  );
  expect(contactAttentionOf(db, [survivor]).get(survivor)!.level).toBe('priorities');
  expect(
    db
      .prepare('SELECT starred FROM slack_conversations WHERE account_id=? AND conversation_id=?')
      .pluck()
      .get(h.account, 'C1'),
  ).toBe(1);
});
it('a chat conversation’s Brief star is its local Favorite, both ways', () => {
  const r = seedRecord(db, 'imessage', 'm');
  const ref = {
    source: 'imessage' as const,
    accountId: r.account_id,
    identity: { kind: 'native' as const, id: 'chat' },
  };
  const conversation = { source: 'imessage' as const, accountId: r.account_id, nativeConversationId: 'chat' };
  expect(conversationFavoriteTarget(ref)).toEqual({ kind: 'conversation', conversation });
  setChatConversationStar(db, ref, true, 1);
  expect(listChatFavorites(db, {}).items.map((f) => f.origins)).toEqual([['local']]);
  setChatFavorite(db, { kind: 'conversation', conversation }, false, 2); // removed in Chat
  expect(listChatFavorites(db, {}).total).toBe(0);
  setChatFavorite(db, { kind: 'conversation', conversation }, true, 3); // added in Chat
  setChatConversationStar(db, ref, false, 4); // removed in Inbox
  expect(listChatFavorites(db, {}).total).toBe(0);
  expect(conversationFavoriteTarget({ ...ref, identity: { kind: 'record', id: r.id } })).toBeNull();
  expect(
    conversationFavoriteTarget({ source: 'gmail', accountId: 'a', identity: { kind: 'native', id: 't' } }),
  ).toBeNull();
  expect(() => setChatConversationStar(db, { ...ref, identity: { kind: 'record', id: r.id } }, true)).toThrow(
    'inbox-star-unsupported',
  );
});
// Value: protects=Remove star on a Slack-starred channel with a local star takes it out of Favorites in Brief and
// leaves Slack's own star unchanged (chat-favorites "Slack star plus local star"); fails_when=only the local origin
// goes; why_new=unify-inbox-stars 3.3; seam=none
it('removing the star of a Slack-starred channel removes it from Favorites and keeps the Slack star', () => {
  const h = slackHarness([catalogEntry('C1', 'channel', { starred: true })], db);
  h.send([slackMessage({ conversation: 'C1', ts: '1700000000.000001', from: party('U1') })]);
  const ref = { source: 'slack' as const, accountId: h.account, identity: { kind: 'native' as const, id: 'C1' } };
  setChatConversationStar(db, ref, true, 1);
  expect(listChatFavorites(db, {}).items[0]?.origins).toEqual(['local', 'provider']);
  setChatConversationStar(db, ref, false, 2);
  expect(listChatFavorites(db, {}).items).toEqual([]);
  expect(db.prepare("SELECT starred FROM slack_conversations WHERE conversation_id='C1'").pluck().get()).toBe(1);
});

// Value: protects=a provider-only Slack favorite can be removed in Brief, stays removed after a Slack catalog check, and
// returns with both origins after Add favorite, with no Slack write (chat-favorites "Provider-only favorite removed and
// added again"); fails_when=Favorites lists slack_conversations.starred alone or Add favorite keeps the opt-out;
// why_new=unify-inbox-stars 3.3; seam=none
it('a provider-only Slack favorite is removed in Brief, stays removed after a catalog check and returns on Add', async () => {
  const h = slackHarness([catalogEntry('C1', 'channel', { starred: true })], db);
  const { upsertSlackCatalog } = await import('../slack/slackConversations');
  const target = {
    kind: 'conversation' as const,
    conversation: { source: 'slack' as const, accountId: h.account, nativeConversationId: 'C1' },
  };
  expect(listChatFavorites(db, {}).items.map((f) => f.origins)).toEqual([['provider']]);
  setChatFavorite(db, target, false, 1);
  expect(listChatFavorites(db, {})).toMatchObject({ items: [], total: 0 });
  upsertSlackCatalog(db, h.account, [catalogEntry('C1', 'channel', { starred: true })], 2);
  expect(listChatFavorites(db, {}).total).toBe(0);
  expect(db.prepare('SELECT starred FROM slack_conversations WHERE account_id=?').pluck().get(h.account)).toBe(1);
  setChatFavorite(db, target, true, 3);
  expect(listChatFavorites(db, {}).items.map((f) => f.origins)).toEqual([['local', 'provider']]);
  expect(db.prepare('SELECT count(*) FROM conversation_star_opt_outs').pluck().get()).toBe(0);
  // A favorite Slack did not star records no opt-out.
  setChatFavorite(db, target, false, 4);
  db.prepare('UPDATE slack_conversations SET starred=0 WHERE account_id=?').run(h.account);
  setChatFavorite(db, target, true, 5);
  setChatFavorite(db, target, false, 6);
  expect(db.prepare('SELECT count(*) FROM conversation_star_opt_outs').pluck().get()).toBe(0);
});

// Value: protects=Remove of a conversation Favorite whose conversation left its catalog still deletes the row, and any
// other refusal (an account pending deletion) is raised, not hidden (unify-inbox-stars review Minor 3); fails_when=
// removeChatFavorite swallows every requireConversation error; why_new=unify-inbox-stars fix round 1; seam=none
it('removes a Favorite whose conversation left the catalog and raises other refusals', async () => {
  const h = slackHarness([catalogEntry('C1', 'channel'), catalogEntry('C2', 'channel')], db);
  const { removeChatFavorite } = await import('./chatLocalState');
  const target = (id: string) => ({
    kind: 'conversation' as const,
    conversation: { source: 'slack' as const, accountId: h.account, nativeConversationId: id },
  });
  setChatFavorite(db, target('C1'), true, 1);
  setChatFavorite(db, target('C2'), true, 2);
  const localId = (id: string) =>
    db.prepare('SELECT id FROM chat_favorites WHERE conversation_id=?').pluck().get(id) as string;
  const [c1, c2] = [localId('C1'), localId('C2')];
  db.prepare("DELETE FROM slack_conversations WHERE account_id=? AND conversation_id='C1'").run(h.account);
  removeChatFavorite(db, c1, 3);
  expect(db.prepare('SELECT conversation_id FROM chat_favorites').pluck().all()).toEqual(['C2']);
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(h.account);
  expect(() => removeChatFavorite(db, c2, 4)).toThrow('chat-account-removing');
  expect(db.prepare('SELECT id FROM chat_favorites').pluck().all()).toEqual([c2]);
});

// unify-teams-shared-surfaces task 4.2: a Teams favorite is a chat favorite like any other.
it('lists a Teams favorite with the other favorites in one alphabetical order', () => {
  const h = slackHarness([catalogEntry('C1', 'channel', { name: 'beta' })], db);
  h.send([slackMessage({ conversation: 'C1', ts: '1700000000.000001', from: party('U1') })]);
  const teams = commitTeamsPage(db, 'tenant:alex@example.org', {
    conversations: [
      { id: 'meet', kind: 'meeting', name: 'Alpha sync' },
      { id: 'chat', kind: 'direct', name: 'Gamma' },
    ],
    messages: [teamsTestMessage('meet', 'm1', 1)],
  });
  const conversation = (source: 'slack' | 'teams', accountId: string, nativeConversationId: string) => ({
    kind: 'conversation' as const,
    conversation: { source, accountId, nativeConversationId },
  });
  setChatFavorite(db, conversation('teams', teams, 'chat'), true, 1);
  setChatFavorite(db, conversation('slack', h.account, 'C1'), true, 1);
  setChatFavorite(db, conversation('teams', teams, 'meet'), true, 1);
  const labels = (page: ReturnType<typeof listChatFavorites>) => page.items.map((f) => [f.label, f.conversationKind]);
  expect(labels(listChatFavorites(db, {}))).toEqual([
    ['Alpha sync', 'group'],
    ['beta', 'channel'],
    ['Gamma', 'direct'],
  ]);
  expect(labels(listChatFavorites(db, { scope: { sources: ['teams'], accountIds: [] } }))).toEqual([
    ['Alpha sync', 'group'],
    ['Gamma', 'direct'],
  ]);
});
