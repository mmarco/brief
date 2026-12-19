import { describe, expect, it } from 'vitest';
import { parseTeamsPage, selfChatSample } from './pages';
import {
  FIXTURE_CHANNEL,
  FIXTURE_CHAT,
  FIXTURE_TENANT,
  OTHER_CHAT,
  teamsHistoryFixture,
} from './browser/__fixtures__/teamsHistory';

const TEAMS = 'https://teams.cloud.microsoft';
const fixture = teamsHistoryFixture(TEAMS);

describe('a history page of a named conversation', () => {
  const parse = (value: unknown, conversation = FIXTURE_CHAT) =>
    parseTeamsPage(value, FIXTURE_TENANT, { conversation });

  it('returns the older-page link of the metadata, and none on the last page', () => {
    expect(parse(fixture.first.json).older).toBe(fixture.links.toOlder);
    expect(parse(fixture.older.json).older).toBe(fixture.links.toLast);
    expect(parse(fixture.last.json).older).toBeUndefined();
  });

  it('returns the root post of a channel reply, and no root for the root post itself', () => {
    const parsed = parse(fixture.channel.json, FIXTURE_CHANNEL);
    const [reply, root] = parsed.messages;
    expect(reply!.root).toBe(root!.id);
    expect(root!.root).toBeUndefined();
    expect(parsed.unsupported).toBe(0);
  });

  it('stops on another tenant, a message of another conversation or a malformed answer, and emits no message', () => {
    for (const value of [fixture.otherTenant.json, fixture.otherConversation.json, fixture.malformed.json]) {
      let result: unknown;
      expect(() => (result = parse(value))).toThrow('teams-page-unverified');
      expect(result).toBeUndefined();
    }
    // A whole page of another conversation stops too.
    expect(() => parse(fixture.first.json, OTHER_CHAT)).toThrow('teams-page-unverified');
  });

  it('stops when a reply names a root in rootMessageId that its conversation link contradicts', () => {
    const body = fixture.channel.json as { messages: Array<Record<string, unknown>> };
    const broken = {
      ...body,
      messages: [{ ...body.messages[0], conversationLink: `${String(body.messages[0]!.conversationLink)}9` }],
    };
    expect(() => parse(broken, FIXTURE_CHANNEL)).toThrow('teams-page-unverified');
  });

  it('stops on an older-page link that is not text', () => {
    const body = fixture.first.json as { _metadata: Record<string, unknown> };
    expect(() => parse({ ...body, _metadata: { ...body._metadata, backwardLink: 42 } })).toThrow(
      'teams-page-unverified',
    );
  });
});

describe('the recorded history shapes (fixtures with made-up content)', () => {
  it.each(['first', 'older', 'last', 'channel'] as const)('parses the %s page with every message supported', (name) => {
    const page = fixture[name];
    expect(page.status).toBe(200);
    const parsed = parseTeamsPage(page.json, FIXTURE_TENANT);
    expect(parsed.unsupported).toBe(0);
    expect(parsed.messages.length).toBeGreaterThan(0);
    // Newest first, as recorded.
    const times = parsed.messages.map((m) => m.sentAt);
    expect([...times].sort((a, b) => b - a)).toEqual(times);
  });

  it('keeps the recorded forms: 13-digit string ids, number sequence ids, the older-page link on all but the last page', () => {
    for (const name of ['first', 'older', 'last', 'channel'] as const) {
      const body = fixture[name].json as { messages: Array<{ id: unknown; sequenceId: unknown }>; _metadata: object };
      for (const m of body.messages) {
        expect(m.id).toMatch(/^\d{13}$/);
        expect(typeof m.sequenceId).toBe('number');
      }
      expect('backwardLink' in body._metadata).toBe(name === 'first' || name === 'older');
    }
  });
});

const tenant = '72f988bf-86f1-41af-91ab-2d7cd011db47';
const item = {
  id: 'm',
  conversationid: 'chat',
  from: 'me',
  messagetype: 'RichText/Html',
  content: '<p>ok <strong>yes</strong><img src="https://example.com/private" onerror="alert(1)"></p>',
  version: '42',
  composetime: '2026-12-12T14:01:10Z',
};
const page = { tenantId: tenant, messages: [item], _metadata: { syncState: 'private' } };
const principal = {
  address: 'ada@example.org',
  tenant,
  accountKey: tenant + ':ada@example.org',
  objectId: '11111111-2222-4333-8444-555555555555',
};
const history =
  'https://teams.cloud.microsoft/api/chatsvc/emea/v1/users/ME/conversations/48%3Anotes/messages?pageSize=50';
const authored = { ...item, conversationid: '48:notes', from: '8:orgid:' + principal.objectId };
it('accepts only matching self messages and rejects partial or mixed history', () => {
  const read = (messages: unknown[], url = history) => selfChatSample(url, { ...page, messages }, principal);
  expect(read([authored])?.messages).toHaveLength(1);
  expect(read([authored])?.messages[0]).toMatchObject({ own: true });
  expect(read([authored, item])).toBeNull();
  expect(read([authored, {}])).toBeNull();
  expect(read([{ ...authored, from: authored.from + '0' }])).toBeNull();
  expect(read([{ ...authored, conversationid: 'other' }])).toBeNull();
  expect(read([{ ...authored, conversationid: 'other' }], history.replace('48%3Anotes', 'other'))).toBeNull();
  expect(read([authored], history.replace('teams.cloud.microsoft', 'example.org'))).toBeNull();
  expect(read([])).toBeNull();
});

it('recognizes explicit deletion evidence without treating empty text as deleted', () => {
  const deleted = { ...item, properties: { deletetime: '1797100283571' } };
  const result = parseTeamsPage({ ...page, messages: [deleted, { ...item, content: '' }] }, tenant);
  expect(result.messages).toMatchObject([{ deleted: true, body: '' }, { deleted: false }]);
  expect(JSON.stringify(result)).not.toContain('yes');
});

it('keeps only recognized text and stable message identity', () => {
  const parsed = parseTeamsPage(page, tenant);
  expect(parsed.messages).toMatchObject([
    { id: 'm', conversation: 'chat', author: 'me', revision: 42, body: 'ok **yes**' },
  ]);
  expect(JSON.stringify(parsed)).not.toMatch(/private|alert|syncState/);
});
it('refuses foreign or missing tenant evidence', () => {
  expect(() => parseTeamsPage(page, 'other')).toThrow();
  expect(() => parseTeamsPage({ ...page, tenantId: undefined }, tenant)).toThrow();
});
it('does not treat system events or unreadable records as deletions', () => {
  const parsed = parseTeamsPage(
    { ...page, messages: [{ ...item, messagetype: 'ThreadActivity' }, { id: 'x' }] },
    tenant,
  );
  expect(parsed).toEqual({ messages: [], unsupported: 2 });
});
