import { describe, expect, it } from 'vitest';
import { validatePayload } from '../../source/contract';
import {
  derivedConversationName,
  mapSlackMessage,
  mapSlackProfile,
  slackPermalink,
  slackText,
  slackTsMs,
  type SlackMapContext,
} from './source-mapper';
import type { SlackMessageRow, SlackUserRow } from './store-reader';

const T = 'T0ACME',
  ME = 'U0ME',
  ANA = 'U1ANA',
  DEV = 'U2DEV';
const NAMES: Record<string, string> = { [ANA]: 'Ana Costa', [DEV]: 'Dev Patel', [ME]: 'Me' };

function ctx(over: Partial<SlackMapContext> = {}): SlackMapContext {
  return {
    teamId: T,
    selfId: ME,
    conversationId: 'C1',
    conversationKind: 'channel',
    conversationName: '#design',
    members: [],
    userName: (id) => NAMES[id] ?? null,
    isBot: (id) => id.startsWith('B'),
    channelName: (id) => (id === 'C1' ? 'design' : null),
    files: [],
    ...over,
  };
}
function row(over: Partial<SlackMessageRow> = {}): SlackMessageRow {
  return {
    channel_id: 'C1',
    ts: '1700000100.000100',
    workspace_id: T,
    user_id: ANA,
    bot_id: null,
    subtype: null,
    thread_ts: null,
    text: 'hello',
    reply_count: 0,
    latest_reply: null,
    edited_ts: null,
    reactions: null,
    thread_last_read: null,
    thread_subscribed: null,
    mentions_self: 0,
    ...over,
  };
}
const valid = (p: unknown): void => validatePayload(p, 'slack');

describe('slackText', () => {
  const names = { user: (id: string) => NAMES[id] ?? null, channel: (id: string) => (id === 'C1' ? 'design' : null) };
  it('renders mentions, links and entities', () => {
    expect(slackText('hi <@U1ANA> see <#C1> and <#C9|ops>', names)).toBe('hi **@Ana Costa** see #design and #ops');
    expect(slackText('hi <@U1ANA> see <#C1>', names)).toBe('hi **@Ana Costa** see #design');
    expect(slackText('ping <@U1|ana>', names)).toBe('ping **@ana**');
    expect(slackText('<!here> <!channel> <!subteam^S1|@eng>', names)).toBe('@here @channel @eng');
    expect(slackText('<https://x.io/a|the doc> <https://x.io/b> <mailto:a@b.co|a@b.co>', names)).toBe(
      '[the doc](https://x.io/a) https://x.io/b [a@b.co](mailto:a@b.co)',
    );
    expect(slackText('a &lt;b&gt; &amp; c', names)).toBe('a <b> & c');
    expect(slackText('*bold* and ~gone~ and a*b*c', names)).toBe('**bold** and ~~gone~~ and a*b*c');
  });
  it('keeps a mention plain inside a bold span and bold elsewhere', () => {
    expect(slackText('*hi <@U1ANA>*', names)).toBe('**hi @Ana Costa**');
    expect(slackText('*<@U1ANA>*', names)).toBe('**@Ana Costa**');
    expect(slackText('~<@U1ANA> left~', names)).toBe('~~**@Ana Costa** left~~');
    expect(slackText('*hi* <@U1ANA> and *<@U1|ana> too*', names)).toBe('**hi** **@Ana Costa** and **@ana too**');
  });
  it('converts no mark with a space just inside an edge', () => {
    for (const typed of ['2 * 3 * 4', 'a ~ b ~ c', '* not bold *', '*bold *', '~ gone~'])
      expect(slackText(typed, names)).toBe(typed);
    expect(slackText('*a* and ~b~ and *a b*', names)).toBe('**a** and ~~b~~ and **a b**');
  });
  it('keeps a mention plain inside code', () => {
    expect(slackText('run `<@U1ANA>` and\n```cc <@U1ANA>\n<@U1ANA>``` then <@U1ANA>', names)).toBe(
      'run `@Ana Costa` and\n```cc @Ana Costa\n@Ana Costa``` then **@Ana Costa**',
    );
  });
  it('keeps placeholder characters in the text and never repeats a name for them', () => {
    const text = '\uE0000\uE001 \uE000\uE002 <@U1ANA>';
    expect(slackText(text, names)).toBe('\uE0000\uE001 \uE000\uE002 **@Ana Costa**');
  });
  it('keeps a placeholder character in a mention label as it is', () => {
    expect(slackText('hi <@U2|c\uE000d> and *<@U2|c\uE000d>*', names)).toBe('hi **@c\uE000d** and **@c\uE000d**');
  });
  it('stays linear on a long unterminated token', () => {
    const t = Date.now();
    slackText(`<${'x'.repeat(200_000)}`, names);
    expect(Date.now() - t).toBeLessThan(500);
  });
});

describe('timestamps and links', () => {
  it('converts Slack timestamps to milliseconds', () => {
    expect(slackTsMs('1700000100.000100')).toBe(1700000100000);
    expect(slackTsMs('1700000100.123456')).toBe(1700000100123);
  });
  it('opens a message in its thread pane in the Slack web client, never through the desktop-app page', () => {
    expect(slackPermalink(T, 'C1', '1700000100.000100', null)).toBe(
      `https://app.slack.com/client/${T}/C1/thread/C1-1700000100.000100`,
    );
    expect(slackPermalink(T, 'G1', '1700000200.000100', '1700000100.000100')).toBe(
      `https://app.slack.com/client/${T}/G1/thread/G1-1700000100.000100`,
    );
  });
  it('refuses IDs and timestamps that are not Slack-shaped', () => {
    expect(slackPermalink('T0/../x', 'C1', '1700000100.000100', null)).toBeUndefined();
    expect(slackPermalink(T, 'C1?x=1', '1700000100.000100', null)).toBeUndefined();
    expect(slackPermalink(T, 'C1', '1700000100', null)).toBeUndefined();
  });
});

describe('mapSlackMessage', () => {
  it('maps an incoming channel message with a direct mention', () => {
    const p = mapSlackMessage(row({ text: 'hi <@U0ME>', mentions_self: 1 }), ctx())!;
    valid(p);
    expect(p).toMatchObject({
      type: 'message',
      direction: 'incoming',
      mentionsSelf: true,
      body: 'hi **@Me**',
      context: 'work',
      timestamp: 1700000100000,
    });
    if (p.type !== 'message') throw new Error('type');
    expect(p.participants).toEqual([
      {
        role: 'sender',
        self: false,
        party: { userId: ANA, value: `slack:${T}:${ANA}`, name: 'Ana Costa', bot: false },
      },
    ]);
    expect(p.deepLink).toBe(`https://app.slack.com/client/${T}/C1/thread/C1-1700000100.000100`);
  });

  it('does not count @here as a mention', () => {
    const p = mapSlackMessage(row({ text: '<!here> ship it', mentions_self: 0 }), ctx())!;
    expect(p).toMatchObject({ mentionsSelf: false });
  });

  it('maps a DM in both directions with the user as the one self party', () => {
    const dm = ctx({ conversationId: 'D1', conversationKind: 'im', conversationName: 'Ana Costa', members: [ANA] });
    const incoming = mapSlackMessage(row({ channel_id: 'D1' }), dm)!;
    const outgoing = mapSlackMessage(row({ channel_id: 'D1', user_id: ME, ts: '1700000200.000100' }), dm)!;
    valid(incoming);
    valid(outgoing);
    if (incoming.type !== 'message' || outgoing.type !== 'message') throw new Error('type');
    expect(incoming.participants.map((x) => [x.role, x.self, x.party.userId])).toEqual([
      ['sender', false, ANA],
      ['to', true, ME],
    ]);
    expect(outgoing.participants.map((x) => [x.role, x.self, x.party.userId])).toEqual([
      ['sender', true, ME],
      ['to', false, ANA],
    ]);
  });

  it('maps a group DM to every other member as a recipient', () => {
    const p = mapSlackMessage(
      row({ channel_id: 'G1' }),
      ctx({ conversationId: 'G1', conversationKind: 'mpim', conversationName: 'Ana, Dev', members: [ME, ANA, DEV] }),
    )!;
    valid(p);
    if (p.type !== 'message') throw new Error('type');
    expect(p.participants.map((x) => [x.role, x.party.userId])).toEqual([
      ['sender', ANA],
      ['to', ME],
      ['to', DEV],
    ]);
  });

  it('keeps thread facts, edits, reactions, files and system messages', () => {
    const p = mapSlackMessage(
      row({
        thread_ts: '1700000000.000100',
        edited_ts: '1700000150.000000',
        reactions: JSON.stringify([
          { name: 'tada', users: [ME, DEV], count: 2 },
          { name: '', users: [] },
        ]),
      }),
      ctx({
        files: [
          {
            channel_id: 'C1',
            ts: '1700000100.000100',
            file_id: 'F1',
            name: 'a.png',
            title: 'A',
            mimetype: 'image/png',
            mode: 'hosted',
            size: 8,
            downloadable: 1,
            external_url: null,
          },
          {
            channel_id: 'C1',
            ts: '1700000100.000100',
            file_id: 'F2',
            name: 'doc',
            title: 'Doc',
            mimetype: null,
            mode: 'external',
            size: 0,
            downloadable: 0,
            external_url: 'https://docs.google.com/document/d/abc/edit',
          },
        ],
      }),
    )!;
    valid(p);
    expect(p).toMatchObject({
      threadTs: '1700000000.000100',
      editedAt: 1700000150000,
      reactions: [{ emoji: 'tada', count: 2, self: true, users: [`slack:${T}:${ME}`, `slack:${T}:${DEV}`] }],
      attachments: [
        { key: 'F1', downloadable: true, size: 8, externalUrl: null },
        {
          key: 'F2',
          downloadable: false,
          mode: 'external',
          size: null,
          externalUrl: 'https://docs.google.com/document/d/abc/edit',
        },
      ],
    });
    expect(mapSlackMessage(row({ subtype: 'channel_join', text: '<@U1ANA> has joined' }), ctx())).toMatchObject({
      system: true,
    });
  });

  // Value: protects=source-storage "Linked document": a file without bytes keeps the link the person shared, and only that (never a Slack file address, a token, plain http or credentials); fails_when=a Slack-hosted or tokened URL is stored, or the shared link is dropped; why_new=review finding on add-slack-source; seam=slackExternalLink
  it("keeps only a shared document's own https link, never a Slack file address", () => {
    const file = (id: string, url: string | null, downloadable = 0) => ({
      channel_id: 'C1',
      ts: '1700000100.000100',
      file_id: id,
      name: id,
      title: id,
      mimetype: null,
      mode: downloadable ? 'hosted' : 'external',
      size: 0,
      downloadable,
      external_url: url,
    });
    const p = mapSlackMessage(
      row(),
      ctx({
        files: [
          file('F1', 'https://docs.google.com/document/d/abc/edit?usp=sharing'),
          file('F2', 'https://files.slack.com/files-pri/T0ACME-F2/doc'),
          file('F3', 'https://acme.slack.com/files/U1/F3'),
          file('F4', 'http://example.com/doc'),
          file('F5', 'https://u:PASSWORD@example.com/doc'),
          file('F6', 'https://example.com/d?t=xoxe-123'),
          file('F7', 'https://example.com/hosted', 1),
          file('F8', 'javascript:alert(1)'),
          file('F9', 'https://example.org/doc?auth=xoxc%2Dsecret'),
          file('F10', 'https://example.org/doc?auth=xoxp%252Dsecret'),
          file('F11', 'https://example.org/doc?auth=%E0%A4%A'),
        ],
      }),
    )!;
    valid(p);
    if (p.type !== 'message') throw new Error('type');
    expect(p.attachments.map((a) => [a.key, a.externalUrl])).toEqual([
      ['F1', 'https://docs.google.com/document/d/abc/edit?usp=sharing'],
      ['F2', null],
      ['F3', null],
      ['F4', null],
      ['F5', null],
      ['F6', null],
      ['F7', null],
      ['F8', null],
      ['F9', null],
      ['F10', null],
      ['F11', null],
    ]);
    // Validation refuses a payload that carries a Slack address as a link.
    expect(() =>
      valid({ ...p, attachments: [{ ...p.attachments[0]!, externalUrl: 'https://files.slack.com/x' }] }),
    ).toThrow('invalid-slack-external-link');
  });

  it('maps a bot message and keeps an empty one with an empty-body state', () => {
    const bot = mapSlackMessage(row({ user_id: null, bot_id: 'B9DEPLOY', subtype: 'bot_message', text: '' }), ctx())!;
    valid(bot);
    expect(bot).toMatchObject({ sender: { userId: 'B9DEPLOY', bot: true }, bodyStatus: 'source-empty', body: '' });
  });
});

describe('mapSlackProfile', () => {
  const user = (over: Partial<SlackUserRow> = {}): SlackUserRow => ({
    id: ANA,
    name: 'ana',
    real_name: 'Ana Costa',
    display_name: 'ana',
    title: 'Designer',
    is_bot: 0,
    is_deleted: 0,
    is_app: 0,
    email: 'Ana@Acme.com',
    phone: '(415) 555-1234',
    team_id: T,
    ...over,
  });
  it('maps a profile card with normalized identities', () => {
    const p = mapSlackProfile(user(), { teamId: T, selfId: ME, region: 'US' })!;
    valid(p);
    expect(p).toMatchObject({
      type: 'profile',
      handle: `slack:${T}:${ANA}`,
      email: 'ana@acme.com',
      phone: '+14155551234',
      realName: 'Ana Costa',
      title: 'Ana Costa',
      bot: false,
      self: false,
      external: false,
    });
  });
  it('drops a phone that does not normalize, and marks bots, deactivated, external and self', () => {
    expect(mapSlackProfile(user({ phone: 'call me' }), { teamId: T, selfId: ME, region: 'US' })).toMatchObject({
      phone: null,
    });
    expect(mapSlackProfile(user({ is_app: 1 }), { teamId: T, selfId: ME, region: 'US' })).toMatchObject({ bot: true });
    expect(mapSlackProfile(user({ is_deleted: 1 }), { teamId: T, selfId: ME, region: 'US' })).toMatchObject({
      deactivated: true,
    });
    expect(mapSlackProfile(user({ team_id: 'T0OTHER' }), { teamId: T, selfId: ME, region: 'US' })).toMatchObject({
      external: true,
    });
    expect(mapSlackProfile(user({ id: ME }), { teamId: T, selfId: ME, region: 'US' })).toMatchObject({ self: true });
  });
});

it('derives DM and group DM names', () => {
  const name = (id: string): string | null => NAMES[id] ?? null;
  expect(derivedConversationName('im', [ANA], ME, name)).toBe('Ana Costa');
  expect(derivedConversationName('mpim', [ME, ANA, DEV, 'U3', 'U4', 'U5'], ME, name)).toBe('Ana, Dev, U3 +2');
});
