/** The fixture Slack web client's controls that the Electron specs use (add-browser-session-sources task 17.5). */
import { describe, expect, it } from 'vitest';
import {
  addSlackConversation,
  addSlackEmoji,
  createSlackWebFixture,
  fixtureTs,
  slackFixtureUserJson,
  slackFixtureWorkspace,
} from './slackWeb';

describe('addSlackConversation', () => {
  it('adds a conversation with its messages, new users and followed threads, and replaces one it holds', () => {
    const now = Date.UTC(2026, 11, 7, 12);
    const w = slackFixtureWorkspace('T0001', now);
    const parent = fixtureTs(now, 19 * 60_000);
    addSlackConversation(w, {
      conversation: { id: 'C3ENG', name: 'finance-sync', kind: 'private', member: true, starred: true },
      messages: [{ ts: parent, user: 'U2DEV', text: 'The tier table', thread_ts: parent }],
      users: [{ id: 'U2DEV', name: 'jonas', real_name: 'Jonas Berg', display_name: 'Jonas Berg' }],
      followed: [parent],
    });
    expect(w.conversations.find((c) => c.id === 'C3ENG')).toMatchObject({ name: 'finance-sync', starred: true });
    expect(w.messages.get('C3ENG')).toEqual([{ ts: parent, user: 'U2DEV', text: 'The tier table', thread_ts: parent }]);
    expect(w.users.find((u) => u.id === 'U2DEV')?.real_name).toBe('Jonas Berg');
    expect(w.followed).toContain(`C3ENG:${parent}`);
    // The workspace's own conversations and users stay.
    expect(w.conversations.map((c) => c.id)).toEqual(expect.arrayContaining(['C1001', 'D1001', 'C3ENG']));
    expect(w.users.map((u) => u.id)).toEqual(expect.arrayContaining(['U0001', 'U0002', 'U2DEV']));

    addSlackConversation(w, {
      conversation: { id: 'C3ENG', name: 'finance', kind: 'private', member: true },
      users: [{ id: 'U0002', name: 'anna', real_name: 'Anna Lindqvist', display_name: 'Anna Lindqvist' }],
      followed: [parent],
    });
    expect(w.conversations.filter((c) => c.id === 'C3ENG')).toEqual([
      { id: 'C3ENG', name: 'finance', kind: 'private', member: true },
    ]);
    expect(w.messages.get('C3ENG')).toEqual([]);
    expect(w.users.filter((u) => u.id === 'U0002').map((u) => u.real_name)).toEqual(['Anna Lindqvist']);
    expect(w.followed.filter((f) => f === `C3ENG:${parent}`)).toHaveLength(1);
  });
});

describe('slackFixtureUserJson', () => {
  it("gives a user's phone in the profile only when the user has one, as Slack's users.list does", () => {
    const anna = { id: 'U1ANA', name: 'anna', real_name: 'Anna Lopez', display_name: 'anna' };
    expect(slackFixtureUserJson('T0001', { ...anna, phone: '+1 (415) 555-1234' }).profile).toMatchObject({
      real_name: 'Anna Lopez',
      phone: '+1 (415) 555-1234',
    });
    expect(slackFixtureUserJson('T0001', anna).profile).not.toHaveProperty('phone');
    expect(slackFixtureUserJson('T0001', anna)).toMatchObject({ id: 'U1ANA', team_id: 'T0001', is_bot: false });
  });
});

// Value: protects=the Slack resilience suite gets the history faults it names; fails_when=a fault hook serves the
// normal answer, or a healed message still has its fault; why_new=make-source-imports-resilient 9.1; seam=none
describe('the fault hooks of the resilience suite (make-source-imports-resilient 9.1)', () => {
  const HOST = 'client.slack.localhost:1';
  const fixture = createSlackWebFixture({ teams: () => [{ team: 'T0001', user: 'U0001' }], now: Date.UTC(2026, 0, 1) });
  const history = async (channel: string, cursor = '') => {
    const form = new URLSearchParams({ token: fixture.token('T0001'), channel, limit: '200' });
    if (cursor) form.set('cursor', cursor);
    const reply = (await fixture.route({
      provider: 'slack',
      app: 'client',
      method: 'POST',
      path: '/api/conversations.history?slack_route=T0001',
      headers: { host: HOST, 'content-type': 'application/x-www-form-urlencoded' },
      body: Buffer.from(form.toString()),
    } as unknown as Parameters<typeof fixture.route>[0]))!;
    return { status: reply.status ?? 200, json: reply.body ? JSON.parse(String(reply.body)) : null };
  };
  type Message = { ts: string; files?: Array<{ id?: string }> };

  it('serves 1 message with a file that has no id, and heals it', async () => {
    const first = fixture.workspace('T0001').messages.get('C1001')![1]!;
    fixture.setMessageFault('T0001', 'C1001', first.ts, 'file-without-id');
    const bad = ((await history('C1001')).json.messages as Message[]).find((m) => m.ts === first.ts)!;
    expect(bad.files).toHaveLength(1);
    expect(bad.files![0]).not.toHaveProperty('id');
    fixture.setMessageFault('T0001', 'C1001', first.ts, null);
    const healed = ((await history('C1001')).json.messages as Message[]).find((m) => m.ts === first.ts)!;
    expect(healed).not.toHaveProperty('files');
  });

  it('serves a conversation whose history answers 503, repeats its cursor, or has another form', async () => {
    fixture.setHistoryFault('T0001', 'D1001', 'server-error');
    expect((await history('D1001')).status).toBe(503);
    fixture.setHistoryFault('T0001', 'D1001', 'repeated-cursor');
    const page = (await history('D1001')).json;
    const again = (await history('D1001', page.response_metadata.next_cursor)).json;
    expect([page.has_more, again.response_metadata.next_cursor]).toEqual([true, page.response_metadata.next_cursor]);
    fixture.setHistoryFault('T0001', 'D1001', 'malformed');
    expect((await history('D1001')).json).toEqual({ ok: true, has_more: false });
    // The other conversations answer as before.
    expect((await history('C1001')).json.messages).toHaveLength(3);
    fixture.setHistoryFault('T0001', 'D1001', null);
    expect((await history('D1001')).json.messages).toHaveLength(2);
  });
});

describe('addSlackEmoji', () => {
  it('adds a PNG, an animated GIF and an alias, and the emoji host serves each image as a decodable file', async () => {
    const origin = 'http://emoji.slack.localhost:1';
    const fixture = createSlackWebFixture({ teams: () => [], emojiOrigin: () => origin });
    const w = fixture.workspace('T0001');
    addSlackEmoji(w, origin, 'chef-kiss', 'png');
    addSlackEmoji(w, origin, 'party-blob', 'gif');
    addSlackEmoji(w, origin, 'shipit-now', { alias: 'rocket' });
    expect(w.emoji).toMatchObject({
      'chef-kiss': `${origin}/T0001/chef-kiss.png`,
      'party-blob': `${origin}/T0001/party-blob.gif`,
      'shipit-now': 'alias:rocket',
    });
    const image = async (path: string) =>
      (await fixture.route({
        provider: 'slack',
        app: 'emoji',
        method: 'GET',
        path,
        headers: { host: 'emoji.slack.localhost:1' },
        body: '',
      } as unknown as Parameters<typeof fixture.route>[0]))!;
    const png = await image('/T0001/chef-kiss.png');
    expect(png).toMatchObject({ type: 'image/png' });
    expect(
      Buffer.from(png.body as Buffer)
        .subarray(12, 16)
        .toString('latin1'),
    ).toBe('IHDR');
    const gif = await image('/T0001/party-blob.gif');
    expect(gif).toMatchObject({ type: 'image/gif' });
    const bytes = Buffer.from(gif.body as Buffer);
    expect(bytes.subarray(0, 6).toString('latin1')).toBe('GIF89a');
    // 2 frames, each with its own graphic control extension.
    expect(bytes.toString('latin1').split('\x21\xf9\x04').length - 1).toBe(2);
    expect(bytes.at(-1)).toBe(0x3b);
  });
});
