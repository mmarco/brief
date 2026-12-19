import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cacheMessages,
  readTeamsCache,
  TeamsCacheUnavailableError,
  teamsUnreadPositions,
  unreadStoreReady,
} from './teamsCache';
const root = {
  id: '100',
  creator: '8:orgid:me',
  messageType: 'RichText/Html',
  content: '<p>Hi</p>',
  version: '123',
  originalArrivalTime: 1100,
  conversationId: 'channel',
  parentMessageId: '100',
  isSentByCurrentUser: true,
  state: 1,
};
const conv = { id: 'channel', name: 'Project', kind: 'channel' as const, teamId: 'team' };
it('accepts only an individual boolean read flag from a matching incoming message', () => {
  const incoming = { ...root, isSentByCurrentUser: false, creator: '8:orgid:other' };
  expect(cacheMessages(conv, [{ ...incoming, isRead: false }], 'me', 0)[0]?.read).toBe(false);
  expect(cacheMessages(conv, [{ ...incoming, unreadCount: 1 }], 'me', 0)[0]?.read).toBeUndefined();
});
it('retains channel reply context, native versions and earlier roots', () => {
  const messages = cacheMessages(
    conv,
    [root, { ...root, id: '101', originalArrivalTime: 2100, creator: '8:orgid:them', isSentByCurrentUser: false }],
    'me',
    2000,
  );
  expect(messages).toMatchObject([
    { id: '100', body: 'Hi', revision: 123, parent: null, own: true },
    { id: '101', parent: '100', own: false },
  ]);
});
it('ignores wrong thread evidence, drafts, stale roots and untrusted own flags', () => {
  expect(
    cacheMessages(
      conv,
      [
        { ...root, conversationId: 'wrong' },
        { ...root, state: 0 },
        { ...root, originalArrivalTime: 1 },
      ],
      'me',
      2000,
    ),
  ).toEqual([]);
  expect(cacheMessages(conv, [{ ...root, creator: '8:orgid:other' }], 'me', 0)[0]?.own).toBe(false);
});
it('keeps deleted records without content and does not turn channel replies into posts', () => {
  expect(cacheMessages(conv, [{ ...root, deleted: true, content: null }], 'me', 0)).toMatchObject([
    { deleted: true, body: '' },
  ]);
  expect(cacheMessages(conv, [{ ...root, parentMessageId: '' }], 'me', 0)).toEqual([]);
});

describe('the unread positions of the conversation store', () => {
  const tenant = 'f1f1f1f1-0000-4000-8000-000000000001';
  const objectId = 'a0a0a0a0-0000-4000-8000-00000000000a';
  const actor = `8:orgid:${objectId}`;
  const other = 'https://fixture.invalid/v1/users/ME/contacts/8:orgid:b0b0b0b0-0000-4000-8000-00000000000b';
  const DAY = 86_400_000;
  const NOW = Date.parse('2026-12-15T12:00:00.000Z');
  it('samples only selected active member chats even without cached message bodies', async () => {
    const first = chat('19:a', 1, true);
    install([
      first,
      chat('19:skip', 1, true),
      { ...first, id: '19:other', members: [] },
      { ...first, id: '19:topic', type: 'Topic', teamId: 'abc' },
      { ...first, id: '19:delete', properties: { isDeleted: true } },
      { ...first, id: '19:foreign', threadProperties: { tenantid: 'elsewhere' } },
      { ...first, id: '19:meeting', type: 'Meeting' },
    ]);
    const facts = await teamsUnreadPositions({
      tenant,
      objectId,
      ids: [],
      sampleChats: {
        selected: ['19:a', '19:other', '19:topic', '19:delete', '19:foreign', '19:meeting'],
        from: NOW - 30 * DAY,
      },
    });
    expect(facts.samples?.map((s) => s.id)).toEqual(['19:a', '19:meeting']);
    expect(facts.samples?.[0]?.horizon).toBe(first.properties.consumptionhorizon);
  });
  const chat = (id: string, daysAgo: number, read: boolean, sequenceId = 12) => {
    const last = NOW - daysAgo * DAY;
    const horizon = read ? last : last - 60_000;
    return {
      id,
      type: 'Chat',
      threadProperties: {
        tenantid: tenant,
        isRead: read,
        retentionHorizon: 0,
        retentionHorizonV2: 0,
      },
      members: [{ id: actor }],
      lastMessage: { id: String(last), from: other, composetime: new Date(last).toISOString(), sequenceId },
      properties: {
        consumptionhorizon: `${horizon};${horizon + 1};123`,
        consumptionHorizonBookmark: `${horizon};bookmark`,
      },
    };
  };
  const channel = (id: string, daysAgo: number) => ({
    id,
    type: 'Topic',
    teamId: '19:fixture-team@thread.tacv2',
    threadProperties: { tenantid: tenant, isRead: false, retentionHorizon: 0, retentionHorizonV2: 0 },
    lastMessage: { id: String(NOW - daysAgo * DAY), composetime: new Date(NOW - daysAgo * DAY).toISOString() },
    properties: { consumptionhorizon: '1;2;3', consumptionHorizonBookmark: '1;bookmark' },
  });
  const SELF = { id: '48:notes', type: 'Chat', threadProperties: { tenantid: tenant }, members: [{ id: actor }] };
  const rows = [
    SELF,
    chat('19:quiet-selected@thread.v2', 3, false),
    chat('19:quiet-other@thread.v2', 4, false),
    chat('19:recent-other@thread.v2', 0, false),
    chat('19:read@thread.v2', 2, true),
    channel('19:channel-a@thread.tacv2', 1),
    channel('19:channel-b@thread.tacv2', 2),
  ];
  const modes: string[] = [];
  function install(list: Array<{ id: string; [field: string]: unknown }>) {
    const name = `Teams:conversation-manager:react-web-client:${tenant}:${objectId}:conversations`;
    const sorted = [...list].sort((a, b) => a.id.localeCompare(b.id));
    const answer = <T>(result: T) => {
      const request = { result, onsuccess: () => undefined, onerror: () => undefined };
      setTimeout(() => request.onsuccess());
      return request;
    };
    const slice = (range: { after: string } | null) => sorted.filter((r) => !range || r.id > range.after).slice(0, 200);
    vi.stubGlobal('location', { origin: 'https://teams.cloud.microsoft' });
    vi.stubGlobal('IDBKeyRange', { lowerBound: (after: string) => ({ after }) });
    vi.stubGlobal('indexedDB', {
      databases: async () => [{ name }],
      open: () => {
        const request = {
          result: {
            close: () => undefined,
            transaction: (_store: string, mode: string) => {
              modes.push(mode);
              return {
                objectStore: () => ({
                  getAll: (range: { after: string } | null) => answer(slice(range)),
                  getAllKeys: (range: { after: string } | null) => answer(slice(range).map((r) => r.id)),
                }),
              };
            },
          },
          onsuccess: () => undefined,
          onerror: () => undefined,
          onupgradeneeded: () => undefined,
          transaction: null,
        };
        setTimeout(() => request.onsuccess());
        return request;
      },
    });
  }
  afterEach(() => {
    vi.unstubAllGlobals();
    modes.length = 0;
  });

  it('returns the unread-position fields of named conversations from a read-only transaction, as digests', async () => {
    install(rows);
    const facts = await teamsUnreadPositions({
      tenant,
      objectId,
      ids: ['19:quiet-selected@thread.v2', '19:channel-a@thread.tacv2'],
    });
    expect(modes.length).toBeGreaterThan(0);
    expect(new Set(modes)).toEqual(new Set(['readonly']));
    for (const id of ['19:quiet-selected@thread.v2', '19:channel-a@thread.tacv2']) {
      const paths = facts.picks[id]!.map((f) => f.path).sort();
      expect(paths).toEqual([
        'properties.consumptionHorizonBookmark',
        'properties.consumptionhorizon',
        'threadProperties.isRead',
        'threadProperties.retentionHorizon',
        'threadProperties.retentionHorizonV2',
      ]);
      for (const field of facts.picks[id]!) expect(field.digest).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(JSON.stringify(facts)).not.toContain(String(NOW - 3 * DAY - 60_000));
    expect(unreadStoreReady(facts)).toBe(true);
  });

  it('is not ready without the self-chat or without unread-position fields', async () => {
    install(rows.filter((r) => r.id !== '48:notes'));
    expect(unreadStoreReady(await teamsUnreadPositions({ tenant, objectId, ids: null }))).toBe(false);
    const bare = { ...chat('19:bare@thread.v2', 3, false), properties: {}, threadProperties: { tenantid: tenant } };
    install([SELF, bare]);
    expect(unreadStoreReady(await teamsUnreadPositions({ tenant, objectId, ids: null }))).toBe(false);
  });

  it('chooses the test chat among the selected conversations only, and names the controls', async () => {
    install(rows);
    const facts = await teamsUnreadPositions({
      tenant,
      objectId,
      ids: null,
      minMessages: 5,
      now: NOW,
      among: ['19:quiet-selected@thread.v2', '19:read@thread.v2', '19:channel-a@thread.tacv2'],
    });
    expect(facts).toMatchObject({ chat: '19:quiet-selected@thread.v2', chatBasis: 'quiet-sequence', chatAgeDays: 3 });
    expect(facts.controls?.chats).toEqual(['19:recent-other@thread.v2', '19:quiet-other@thread.v2']);
    // With no selected unread chat, there is no test chat.
    const none = await teamsUnreadPositions({ tenant, objectId, ids: null, now: NOW, among: ['19:read@thread.v2'] });
    expect(none.chat).toBeNull();
  });
});

describe('the cache reader', () => {
  const held = { accountKey: 'tenant:ada@example.org', address: 'ada@example.org', tenant: 'tenant', objectId: 'me' };
  it('reports a missing client store as 1 stable error, whatever prefix Playwright adds to the page error', async () => {
    // Playwright names the call and the page error: "page.evaluate: Error: teams-cache-unavailable" with a stack.
    const page = {
      evaluate: vi.fn(async () => {
        throw new Error('page.evaluate: Error: teams-cache-unavailable\n    at eval (eval at evaluate :3:9)');
      }),
    };
    const read = readTeamsCache(page as never, held, [], () => true, 0);
    await expect(read).rejects.toBeInstanceOf(TeamsCacheUnavailableError);
    await expect(read).rejects.toThrow(/^teams-cache-unavailable$/);
    // Any other page error stays as it was.
    page.evaluate.mockRejectedValueOnce(new Error('page.evaluate: Error: teams-cache-read'));
    await expect(readTeamsCache(page as never, held, [], () => true, 0)).rejects.toThrow(
      'page.evaluate: Error: teams-cache-read',
    );
  });
});

// Value: protects=inline emoji; fails_when=emoji disappears; why_new=rich body proof; seam=cache
it('recovers Unicode image emoji with the previous rendering, excluding unrelated images', () => {
  const read = (content: string) => cacheMessages(conv, [{ ...root, content }], 'me', 0)[0];
  expect(read('<p>Hi <img alt="😀"></p>')).toMatchObject({ body: 'Hi 😀', legacyBody: 'Hi' });
  expect(read('<img alt="👩‍💻">')?.body).toBe('👩‍💻');
  expect(read('<img alt="avatar">')?.body).toBe('');
  expect(read('<p>Hi 😀</p>')?.body).toBe('Hi 😀');
});

// Value: protects=prior mixed text; fails_when=unsupported inline image seems complete; why_new=partial markup; seam=cache
it('flags an unrecognized inline image even with visible text', () => {
  expect(cacheMessages(conv, [{ ...root, content: '<p>Hello<img alt="unknown"></p>' }], 'me', 0)[0]).toMatchObject({
    body: 'Hello',
    uncertainBody: true,
  });
});

// Value: protects=Teams static emoji; fails_when=blank or paired alternative drops known emoji; why_new=live cache; seam=converter
it('accepts a verified smile or paired Unicode from Teams and ignores an unrelated image', () => {
  const read = (tag: string) => cacheMessages(conv, [{ ...root, content: '<p>Hi ' + tag + '</p>' }], 'me', 0)[0]?.body;
  const src =
    'https://statics.teams.cdn.office.net/evergreen-assets/personal-expressions/v2/assets/emoticons/smile/default/20_f.png';
  const tag = '<img itemtype="http://schema.skype.com/Emoji" itemid="smile" src="' + src + '">';
  expect(read(tag)).toBe('Hi 🙂');
  expect(read(tag.replace('statics.teams.cdn.office.net', 'elsewhere.invalid'))).toBe('Hi');
  expect(read(tag.replace('Emoji', 'Image'))).toBe('Hi');
  expect(read(tag.replace('itemid=', 'alt="👍🏽👍🏽" itemid='))).toBe('Hi 👍🏽👍🏽');
});
