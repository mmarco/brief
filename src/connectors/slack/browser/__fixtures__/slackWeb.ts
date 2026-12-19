/**
 * The fixture Slack web client (add-browser-session-sources D10, tasks 8.4 to 8.8). It serves the client page and the
 * Slack web API methods of the signed-in workspaces on the fixture page server's `client.slack.localhost` host, the
 * file downloads on the same host, and custom emoji images on `emoji.slack.localhost`. The spike recorded that the
 * web client calls Slack web API methods with the page's own token in the form body and the page's routing query
 * (`slack_route`), and that a call without the routing query fails. Everything else here is the fixture design of
 * this change, and tasks 15.x confirm it on a real workspace:
 *
 * - `GET /client/<team>` is the client page of that signed-in workspace. A workspace that is not signed in goes to
 *   the sign-in host. The page keeps its token in its own script and in the client's `localConfig_v2`, sets the `d`
 *   session cookie, and makes the client's first data call, `client.userBoot`, as a multipart form with the token.
 * - `POST /api/<method>?_x_id=…&slack_route=<team>` is a web API call. Without the workspace's token or without the
 *   routing query it answers `{ok:false,error:"invalid_auth"}`. Slack answers HTTP 200 with `ok` and `error`.
 * - `GET /files-pri/<team>-<file>/download/<name>` downloads a file with the `d` cookie, as `url_private_download`.
 * - `GET /<team>/<name>.png` on the emoji host is a custom emoji image. It needs no session.
 *
 * The fixture records each web API call as `<team> <method>`, each other request as `GET <path>`, and counts the
 * calls that change state at the provider.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { FixtureReply, FixtureRoute } from '../../../../shared/node/browser-session/testing/fixturePageServer';

export interface SlackFixtureTeam {
  team: string;
  user: string;
  name?: string;
}

export interface SlackFixtureMessage {
  ts: string;
  user: string;
  text: string;
  blocks?: unknown[];
  thread_ts?: string;
  client_msg_id?: string;
  files?: Array<{ id: string; name: string; title: string; mimetype: string; size: number }>;
  reactions?: Array<{ name: string; users: string[]; count: number }>;
}

export interface SlackFixtureConversation {
  id: string;
  name: string;
  kind: 'channel' | 'private' | 'im' | 'mpim';
  member: boolean;
  user?: string;
  members?: string[];
  starred?: boolean;
  muted?: boolean;
  last_read?: string;
}

export interface SlackFixtureUser {
  id: string;
  name: string;
  real_name: string;
  display_name: string;
  title?: string;
  email?: string;
  /** The profile's phone as the user typed it, for example `+1 (415) 555-1234`. */
  phone?: string;
  is_bot?: boolean;
}

/** A user as `users.list` and `users.info` answer it for the workspace `team`. */
export function slackFixtureUserJson(team: string, u: SlackFixtureUser) {
  return {
    id: u.id,
    team_id: team,
    name: u.name,
    real_name: u.real_name,
    deleted: false,
    is_bot: u.is_bot ?? false,
    is_app_user: false,
    profile: {
      display_name: u.display_name,
      real_name: u.real_name,
      title: u.title ?? '',
      ...(u.email ? { email: u.email } : {}),
      ...(u.phone ? { phone: u.phone } : {}),
    },
  };
}

export interface SlackFixtureWorkspace {
  team: string;
  self: string;
  teamName: string;
  domain: string;
  conversations: SlackFixtureConversation[];
  messages: Map<string, SlackFixtureMessage[]>;
  users: SlackFixtureUser[];
  sections: Array<{ id: string; name: string; channels: string[] }>;
  vips: string[];
  emoji: Record<string, string>;
  files: Map<string, Buffer>;
  followed: string[];
}

/**
 * A conversation that a spec adds to a fixture workspace (add-browser-session-sources task 17.5), with its messages,
 * the users it names that the workspace lacks, and the threads of it that the user follows. A conversation or user
 * the workspace already holds is replaced.
 */
export interface AddedSlackConversation {
  conversation: SlackFixtureConversation;
  messages?: SlackFixtureMessage[];
  users?: SlackFixtureUser[];
  /** The thread parents (`ts`) of this conversation that the user follows. */
  followed?: string[];
}

/** Adds `added` to the workspace `w`, as `AddedSlackConversation` describes. */
export function addSlackConversation(w: SlackFixtureWorkspace, added: AddedSlackConversation): void {
  const { conversation } = added;
  w.conversations = [...w.conversations.filter((c) => c.id !== conversation.id), conversation];
  w.messages.set(conversation.id, [...(added.messages ?? [])]);
  for (const user of added.users ?? []) w.users = [...w.users.filter((u) => u.id !== user.id), user];
  for (const ts of added.followed ?? []) {
    const key = `${conversation.id}:${ts}`;
    if (!w.followed.includes(key)) w.followed.push(key);
  }
}

/** What the fixture can serve in a changed form: a method's answer without its expected fields. */
export type SlackMalformed = string | null;

/** How the fixture answers the next post (`setPostOutcome`). */
export type SlackPostOutcome = 'lost' | 'hidden' | 'lost-hidden' | 'refused' | 'ratelimited';

/**
 * A fault of 1 message (make-source-imports-resilient 9.1). `file-without-id`: the message has a file with no id, so
 * the message has another form. `no-ts`: the message has no timestamp, so it has another form and no usable id.
 */
export type SlackMessageFault = 'file-without-id' | 'no-ts';

/**
 * A fault of the history of 1 conversation (make-source-imports-resilient 9.1). `server-error`: every answer is 503.
 * `repeated-cursor`: every answer is the first page, with the same next cursor. `malformed`: the answer has no list of
 * messages.
 */
export type SlackHistoryFault = 'server-error' | 'repeated-cursor' | 'malformed';

export interface SlackWebFixture {
  route: FixtureRoute;
  /** Each web API call as `<team> <method>`, and each other request as `GET <path>` without the query. */
  calls(): readonly string[];
  /** Each web API call with its conversation, thread and time fields (never the token). */
  apiCalls(): ReadonlyArray<{
    team: string;
    method: string;
    channel?: string;
    ts?: string;
    oldest?: string;
    latest?: string;
  }>;
  /** The web API methods that `team` called, in order. */
  methodsOf(team: string): readonly string[];
  /** The page token of `team`. Only for tests that assert it never leaves the page. */
  token(team: string): string;
  /** The `d` session cookie value. Only for tests that assert it never leaves the page. */
  cookie(): string;
  workspace(team: string): SlackFixtureWorkspace;
  /** The emoji image requests, and whether any carried a cookie or an authorization header. */
  emojiRequests(): ReadonlyArray<{ path: string; credentials: boolean }>;
  /** Serves `method` (or every method) without its expected fields until set to null. */
  setMalformed(method: SlackMalformed): void;
  /** The next `count` web API calls answer 429 with this retry time. */
  throttle(count: number, retryAfterSeconds: number): void;
  /** How many calls changed state at the provider. */
  stateChanges(): number;
  /** A new message in a conversation of `team`. */
  add(team: string, conversation: string, message: SlackFixtureMessage): void;
  /** The messages that `chat.postMessage` posted for `team`. */
  posts(team: string): readonly SlackFixtureMessage[];
  /**
   * The next post: `lost` applies it and answers no response, `hidden` applies it but no read lists it, `lost-hidden`
   * does both, `refused` answers `{ok:false,error:"channel_not_found"}`, `ratelimited` answers 429.
   */
  setPostOutcome(outcome: SlackPostOutcome | null): void;
  /** `conversations.info` of `from` answers the conversation `to` (a moved or shared conversation), or as itself. */
  setConversationAlias(from: string, to: string | null): void;
  /** The reactions of one message as the provider holds them. */
  reactions(team: string, conversation: string, ts: string): ReadonlyArray<{ name: string; users: string[] }>;
  /** Gives 1 message a fault in every answer that holds it. Null heals the message. */
  setMessageFault(team: string, conversation: string, ts: string, fault: SlackMessageFault | null): void;
  /** Gives the history of 1 conversation a fault. Null heals the conversation. */
  setHistoryFault(team: string, conversation: string, fault: SlackHistoryFault | null): void;
}

const DAY = 86_400_000;
const HOUR = 3_600_000;

/** A Slack timestamp `ageMs` before `now`, with a fixed micro part. */
export const fixtureTs = (now: number, ageMs: number, micro = 100): string =>
  `${Math.floor((now - ageMs) / 1000)}.${String(micro).padStart(6, '0')}`;

/** The bytes of the Acme workspace's `notes.txt`. */
export const SLACK_FIXTURE_NOTES = Buffer.from('Release notes\nThe fixture file of the Slack web client.\n');
/** The bytes of a custom emoji image: a decodable 1×1 PNG. */
export const SLACK_FIXTURE_EMOJI = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
/** The bytes of an animated custom emoji: a decodable 1×1 GIF with 2 frames that loops. */
export const SLACK_FIXTURE_EMOJI_GIF = (() => {
  const frame = [
    0x21, 0xf9, 0x04, 0x04, 0x0a, 0x00, 0x00, 0x00, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0x02, 0x02, 0x44, 0x01, 0,
  ];
  return Buffer.concat([
    Buffer.from('GIF89a', 'latin1'),
    Buffer.from([1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 0xff, 0xff, 0xff]),
    Buffer.from([0x21, 0xff, 0x0b]),
    Buffer.from('NETSCAPE2.0', 'latin1'),
    Buffer.from([0x03, 0x01, 0x00, 0x00, 0x00]),
    Buffer.from(frame),
    Buffer.from(frame),
    Buffer.from([0x3b]),
  ]);
})();

/**
 * Adds the custom emoji `name` to the workspace `w` (add-browser-session-sources task 17): an image on the emoji host
 * at `origin` (`png`, or an animated `gif`), or an alias of another emoji.
 */
export function addSlackEmoji(
  w: SlackFixtureWorkspace,
  origin: string,
  name: string,
  value: 'png' | 'gif' | { alias: string },
): void {
  w.emoji[name] = typeof value === 'string' ? `${origin}/${w.team}/${name}.${value}` : `alias:${value.alias}`;
}

/** The fixture workspaces: Acme (`T0001`, the user `U0001`) and Other (`T0002`, the user `U0009`). */
export function slackFixtureWorkspace(team: string, now: number, emojiOrigin = ''): SlackFixtureWorkspace {
  if (team === 'T0002')
    return {
      team,
      self: 'U0009',
      teamName: 'Other',
      domain: 'other',
      conversations: [{ id: 'C2001', name: 'ops', kind: 'channel', member: true }],
      messages: new Map([['C2001', [{ ts: fixtureTs(now, 6 * HOUR), user: 'U0010', text: 'Deploy at noon' }]]]),
      users: [
        { id: 'U0009', name: 'fixture.other', real_name: 'Fixture Other', display_name: 'Fixture Other' },
        { id: 'U0010', name: 'dev', real_name: 'Dee Ops', display_name: 'Dee' },
      ],
      sections: [],
      vips: [],
      emoji: {},
      files: new Map(),
      followed: [],
    };
  const parent = fixtureTs(now, DAY);
  return {
    team,
    self: 'U0001',
    teamName: 'Acme',
    domain: 'acme',
    conversations: [
      { id: 'C1001', name: 'general', kind: 'channel', member: true, starred: true },
      { id: 'C1002', name: 'random', kind: 'channel', member: false },
      { id: 'D1001', name: '', kind: 'im', member: true, user: 'U0002' },
      // The DM with Slack's built-in Slackbot: the only conversation that the real-account write proof writes in.
      { id: 'D1002', name: '', kind: 'im', member: true, user: 'USLACKBOT' },
    ],
    messages: new Map([
      [
        'C1001',
        [
          {
            ts: fixtureTs(now, 3 * DAY),
            user: 'U0002',
            text: 'Welcome to Acme',
            files: [
              {
                id: 'F1001',
                name: 'notes.txt',
                title: 'Release notes',
                mimetype: 'text/plain',
                size: SLACK_FIXTURE_NOTES.length,
              },
            ],
          },
          { ts: fixtureTs(now, 2 * DAY), user: 'U0001', text: 'Thanks <@U0002>' },
          { ts: parent, user: 'U0002', text: 'Release plan :party:', thread_ts: parent },
          { ts: fixtureTs(now, 20 * HOUR), user: 'U0001', text: 'Looks good', thread_ts: parent },
        ],
      ],
      ['C1002', [{ ts: fixtureTs(now, 2 * DAY), user: 'U0003', text: 'Not selected' }]],
      [
        'D1001',
        [
          { ts: fixtureTs(now, 5 * HOUR), user: 'U0002', text: 'Lunch?' },
          { ts: fixtureTs(now, 4 * HOUR), user: 'U0001', text: 'Yes' },
        ],
      ],
    ]),
    users: [
      {
        id: 'U0001',
        name: 'fixture.user',
        real_name: 'Fixture User',
        display_name: 'Fixture',
        email: 'fixture.user@acme.example',
      },
      {
        id: 'U0002',
        name: 'ana',
        real_name: 'Ana Costa',
        display_name: 'Ana',
        title: 'Designer',
        email: 'ana@acme.example',
      },
      { id: 'U0003', name: 'rui', real_name: 'Rui Lima', display_name: 'Rui' },
    ],
    sections: [{ id: 'S1001', name: 'Projects', channels: ['C1001'] }],
    vips: ['U0002'],
    emoji: {
      party: `${emojiOrigin}/T0001/party.png`,
      shipit: 'alias:party',
      blink: `${emojiOrigin}/T0001/blink.png`,
      away: 'https://elsewhere.example/away.png',
    },
    files: new Map([['F1001', SLACK_FIXTURE_NOTES]]),
    followed: [`C1001:${parent}`],
  };
}

const json = (value: unknown, status = 200, headers: Record<string, string> = {}): FixtureReply => ({
  status,
  type: 'application/json; charset=utf-8',
  headers,
  body: JSON.stringify(value),
});
const html = (body: string): FixtureReply => ({ type: 'text/html; charset=utf-8', body });

const kindFlags = (c: SlackFixtureConversation) => ({
  is_channel: c.kind === 'channel',
  is_group: c.kind === 'private',
  is_im: c.kind === 'im',
  is_mpim: c.kind === 'mpim',
  is_private: c.kind !== 'channel',
});

export function createSlackWebFixture(o: {
  teams(): readonly SlackFixtureTeam[];
  now?: number;
  /** The emoji host's origin, for the image addresses of the emoji list. */
  emojiOrigin?: () => string;
}): SlackWebFixture {
  const now = o.now ?? Date.now();
  const tokens = new Map<string, string>();
  const cookie = `d-${randomBytes(12).toString('hex')}`;
  const calls: string[] = [];
  const apiCalls: Array<{
    team: string;
    method: string;
    channel?: string;
    ts?: string;
    oldest?: string;
    latest?: string;
  }> = [];
  const workspaces = new Map<string, SlackFixtureWorkspace>();
  const posted = new Map<string, SlackFixtureMessage[]>();
  const hidden = new Set<string>();
  const emojiRequests: Array<{ path: string; credentials: boolean }> = [];
  let malformed: SlackMalformed = null;
  const aliases = new Map<string, string>();
  let throttles = 0;
  let retryAfter = 0;
  let changes = 0;
  let postOutcome: SlackPostOutcome | null = null;
  const messageFaults = new Map<string, SlackMessageFault>();
  const historyFaults = new Map<string, SlackHistoryFault>();

  const tokenOf = (team: string): string => {
    let token = tokens.get(team);
    if (!token) tokens.set(team, (token = `xoxc-${team}-${randomBytes(16).toString('hex')}`));
    return token;
  };
  const workspace = (team: string): SlackFixtureWorkspace => {
    let w = workspaces.get(team);
    if (!w) workspaces.set(team, (w = slackFixtureWorkspace(team, now, o.emojiOrigin?.() ?? '')));
    return w;
  };
  const signedIn = (team: string): SlackFixtureTeam | undefined => o.teams().find((t) => t.team === team);
  const visible = (w: SlackFixtureWorkspace, conversation: string): SlackFixtureMessage[] =>
    (w.messages.get(conversation) ?? []).filter((m) => !hidden.has(`${w.team}:${conversation}:${m.ts}`));

  const messageJson = (w: SlackFixtureWorkspace, conversation: string, m: SlackFixtureMessage, origin: string) => {
    const replies = visible(w, conversation).filter((r) => r.thread_ts === m.ts && r.ts !== m.ts);
    const fault = messageFaults.get(`${w.team}:${conversation}:${m.ts}`);
    return {
      type: 'message',
      ...(fault === 'no-ts' ? {} : { ts: m.ts }),
      user: m.user,
      text: m.text,
      ...(m.blocks ? { blocks: m.blocks } : {}),
      team: w.team,
      ...(m.client_msg_id ? { client_msg_id: m.client_msg_id } : {}),
      ...(m.thread_ts ? { thread_ts: m.thread_ts } : {}),
      ...(m.thread_ts === m.ts
        ? {
            reply_count: replies.length,
            latest_reply: replies.at(-1)?.ts ?? m.ts,
            reply_users: [...new Set(replies.map((r) => r.user))],
            subscribed: w.followed.includes(`${conversation}:${m.ts}`),
            last_read: replies[0]?.ts ?? m.ts,
          }
        : {}),
      ...(m.reactions?.length ? { reactions: m.reactions } : {}),
      ...(messageFaults.get(`${w.team}:${conversation}:${m.ts}`) === 'file-without-id'
        ? { files: [{ name: 'lost.txt', title: 'Lost', mimetype: 'text/plain', size: 1, mode: 'hosted' }] }
        : {}),
      ...(m.files && !messageFaults.has(`${w.team}:${conversation}:${m.ts}`)
        ? {
            files: m.files.map((f) => ({
              ...f,
              mode: 'hosted',
              url_private: `${origin}/files-pri/${w.team}-${f.id}/${encodeURIComponent(f.name)}`,
              url_private_download: `${origin}/files-pri/${w.team}-${f.id}/download/${encodeURIComponent(f.name)}`,
            })),
          }
        : {}),
    };
  };

  const userJson = (w: SlackFixtureWorkspace, u: SlackFixtureUser) => slackFixtureUserJson(w.team, u);

  const conversationJson = (c: SlackFixtureConversation) => ({
    id: c.id,
    name: c.name,
    ...kindFlags(c),
    is_archived: false,
    is_member: c.member,
    ...(c.user ? { user: c.user } : {}),
    ...(c.members ? { members: c.members } : {}),
    ...(c.kind === 'im' ? {} : { num_members: 12 }),
  });

  function api(w: SlackFixtureWorkspace, method: string, form: URLSearchParams, origin: string): FixtureReply {
    const field = (name: string): string => form.get(name) ?? '';
    if (malformed === method || malformed === '*') return json({ ok: true });
    const conversation = (id: string) => w.conversations.find((c) => c.id === id);
    switch (method) {
      case 'auth.test':
        return json({
          ok: true,
          url: `https://${w.domain}.slack.com/`,
          team: w.teamName,
          user: w.users.find((u) => u.id === w.self)?.name ?? '',
          team_id: w.team,
          user_id: w.self,
        });
      case 'client.userBoot':
        return json({
          ok: true,
          self: { id: w.self, name: w.users.find((u) => u.id === w.self)?.name ?? '' },
          team: { id: w.team, name: w.teamName, domain: w.domain, url: `https://${w.domain}.slack.com/` },
          channels: w.conversations.filter((c) => c.kind !== 'im').map(conversationJson),
          ims: w.conversations.filter((c) => c.kind === 'im').map(conversationJson),
          starred: w.conversations.filter((c) => c.starred).map((c) => c.id),
          prefs: {
            vip_users: w.vips.join(','),
            muted_channels: w.conversations
              .filter((c) => c.muted)
              .map((c) => c.id)
              .join(','),
          },
        });
      case 'users.channelSections.list':
        return json({
          ok: true,
          channel_sections: w.sections.map((s) => ({
            channel_section_id: s.id,
            name: s.name,
            type: 'standard',
            channel_ids_page: { channel_ids: s.channels, count: s.channels.length },
          })),
        });
      case 'client.counts': {
        const counts = (kind: SlackFixtureConversation['kind'][]) =>
          w.conversations
            .filter((c) => kind.includes(c.kind) && c.member)
            .map((c) => {
              const latest = visible(w, c.id)
                .map((m) => m.ts)
                .sort()
                .at(-1);
              return {
                id: c.id,
                last_read: c.last_read ?? '0000000000.000000',
                latest: latest ?? '0000000000.000000',
                mention_count: 0,
                has_unreads: latest !== undefined && latest > (c.last_read ?? ''),
                // The real answer (2026-12-06) also has these.
                history_invalid: '0000000000.000000',
                updated: latest ?? '0000000000.000000',
              };
            });
        return json({
          ok: true,
          channels: counts(['channel', 'private']),
          mpims: counts(['mpim']),
          ims: counts(['im']),
          // The real answer (2026-12-06) has no unread count of each channel for threads.
          threads: { has_unreads: false, mention_count: 0 },
        });
      }
      case 'search.messages': {
        const query = field('query');
        const inChannel = /in:<#([A-Z0-9]+)>/.exec(query)?.[1];
        const all = w.conversations.flatMap((c) => visible(w, c.id).map((m) => ({ c, m })));
        const matches = all.filter(({ c, m }) => {
          if (inChannel)
            return c.id === inChannel && query.includes('is:thread') && !!m.thread_ts && m.thread_ts !== m.ts;
          if (query.startsWith('from:me')) return m.user === w.self;
          return m.text.includes(`<@${w.self}>`);
        });
        return json({
          ok: true,
          query,
          messages: {
            total: matches.length,
            matches: matches.map(({ c, m }) => ({
              channel: { id: c.id, name: c.name },
              ts: m.ts,
              user: m.user,
              text: m.text,
              ...(m.thread_ts && m.thread_ts !== m.ts ? { thread_ts: m.thread_ts } : {}),
            })),
            paging: { count: matches.length, total: matches.length, page: 1, pages: 1 },
          },
        });
      }
      case 'conversations.history': {
        const c = conversation(field('channel'));
        if (!c) return json({ ok: false, error: 'channel_not_found' });
        if (!c.member && c.kind !== 'channel') return json({ ok: false, error: 'not_in_channel' });
        const fault = historyFaults.get(`${w.team}:${c.id}`);
        if (fault === 'server-error') return { status: 503, body: '' };
        if (fault === 'malformed') return json({ ok: true, has_more: false });
        const oldest = field('oldest') || '0';
        const latest = field('latest') || '9999999999.999999';
        const inclusive = field('inclusive') === 'true' || field('inclusive') === '1';
        const limit = Math.max(1, Math.min(200, Number(field('limit')) || 100));
        const start = fault === 'repeated-cursor' ? 0 : Number(field('cursor') || '0');
        const top = visible(w, c.id)
          .filter((m) => !m.thread_ts || m.thread_ts === m.ts)
          .filter((m) => (inclusive ? m.ts >= oldest && m.ts <= latest : m.ts > oldest && m.ts < latest))
          .sort((a, b) => (a.ts < b.ts ? 1 : -1));
        const page = top.slice(start, start + limit);
        if (fault === 'repeated-cursor')
          return json({
            ok: true,
            messages: page.map((m) => messageJson(w, c.id, m, origin)),
            has_more: true,
            response_metadata: { next_cursor: 'again' },
          });
        const more = start + limit < top.length;
        return json({
          ok: true,
          messages: page.map((m) => messageJson(w, c.id, m, origin)),
          has_more: more,
          response_metadata: { next_cursor: more ? String(start + limit) : '' },
        });
      }
      case 'conversations.replies': {
        const c = conversation(field('channel'));
        if (!c) return json({ ok: false, error: 'channel_not_found' });
        const ts = field('ts');
        const oldest = field('oldest') || '0';
        const thread = visible(w, c.id).filter((m) => m.ts === ts || m.thread_ts === ts);
        if (!thread.some((m) => m.ts === ts)) return json({ ok: false, error: 'thread_not_found' });
        const latest = field('latest');
        const inclusive = field('inclusive') === 'true' || field('inclusive') === '1';
        const list = thread
          .filter((m) => m.ts === ts || m.ts >= oldest)
          .filter((m) => !latest || m.ts === ts || (inclusive ? m.ts <= latest : m.ts < latest))
          .sort((a, b) => (a.ts < b.ts ? -1 : 1));
        return json({
          ok: true,
          messages: list.map((m) => messageJson(w, c.id, m, origin)),
          has_more: false,
          response_metadata: { next_cursor: '' },
        });
      }
      case 'subscriptions.thread.getView':
        return json({
          ok: true,
          threads: w.followed.flatMap((key) => {
            const [id = '', ts = ''] = key.split(':');
            const root = visible(w, id).find((m) => m.ts === ts);
            return root ? [{ root_msg: { ...messageJson(w, id, root, origin), channel: id } }] : [];
          }),
          has_more: false,
        });
      case 'users.info': {
        const u = w.users.find((x) => x.id === field('user'));
        return u ? json({ ok: true, user: userJson(w, u) }) : json({ ok: false, error: 'user_not_found' });
      }
      case 'emoji.list':
        return json({ ok: true, emoji: w.emoji });
      case 'files.info': {
        for (const [id, list] of w.messages)
          for (const m of list)
            for (const f of m.files ?? [])
              if (f.id === field('file')) {
                const full = messageJson(w, id, m, origin).files?.find((x) => 'id' in x && x.id === f.id);
                return json({ ok: true, file: full });
              }
        return json({ ok: false, error: 'file_not_found' });
      }
      case 'conversations.info': {
        const c = conversation(field('channel'));
        if (!c) return json({ ok: false, error: 'channel_not_found' });
        const shown = conversation(aliases.get(c.id) ?? c.id) ?? c;
        // The real workspace (2026-12-06): an IM answers `is_im` and `user`, without `is_member` or `is_read_only`.
        if (shown.kind === 'im') {
          const { is_member: _member, ...im } = conversationJson(shown);
          return json({ ok: true, channel: im });
        }
        return json({ ok: true, channel: { ...conversationJson(shown), is_read_only: false } });
      }
      case 'chat.postMessage': {
        const c = conversation(field('channel'));
        if (postOutcome === 'refused' || !c) {
          postOutcome = null;
          return json({ ok: false, error: 'channel_not_found' });
        }
        if (postOutcome === 'ratelimited') {
          postOutcome = null;
          return json({ ok: false, error: 'ratelimited' }, 429, { 'retry-after': '30' });
        }
        const ts = `${Math.floor(Date.now() / 1000)}.${String(changes + 1).padStart(6, '0')}`;
        const message: SlackFixtureMessage = {
          ts,
          user: w.self,
          text: field('text'),
          ...(field('thread_ts') ? { thread_ts: field('thread_ts') } : {}),
          ...(field('client_msg_id') ? { client_msg_id: field('client_msg_id') } : {}),
        };
        changes++;
        w.messages.set(c.id, [...(w.messages.get(c.id) ?? []), message]);
        posted.set(w.team, [...(posted.get(w.team) ?? []), message]);
        const outcome = postOutcome;
        postOutcome = null;
        if (outcome === 'hidden' || outcome === 'lost-hidden') hidden.add(`${w.team}:${c.id}:${ts}`);
        if (outcome === 'lost' || outcome === 'lost-hidden') return { status: 502, body: '' };
        return json({ ok: true, channel: c.id, ts, message: messageJson(w, c.id, message, origin) });
      }
      case 'reactions.add':
      case 'reactions.remove': {
        const c = conversation(field('channel'));
        const m = c && visible(w, c.id).find((x) => x.ts === field('timestamp'));
        if (!m) return json({ ok: false, error: 'message_not_found' });
        const name = field('name');
        const list = (m.reactions ??= []);
        const held = list.find((r) => r.name === name);
        if (method === 'reactions.add') {
          if (held?.users.includes(w.self)) return json({ ok: false, error: 'already_reacted' });
          if (held) {
            held.users.push(w.self);
            held.count++;
          } else list.push({ name, users: [w.self], count: 1 });
        } else {
          if (!held?.users.includes(w.self)) return json({ ok: false, error: 'no_reaction' });
          held.users = held.users.filter((u) => u !== w.self);
          held.count--;
          if (!held.count) list.splice(list.indexOf(held), 1);
        }
        changes++;
        return json({ ok: true });
      }
      case 'reactions.get': {
        const c = conversation(field('channel'));
        const m = c && visible(w, c.id).find((x) => x.ts === field('timestamp'));
        if (!c || !m) return json({ ok: false, error: 'message_not_found' });
        return json({ ok: true, type: 'message', channel: c.id, message: messageJson(w, c.id, m, origin) });
      }
      default:
        return json({ ok: false, error: 'unknown_method' });
    }
  }

  const clientPage = (team: SlackFixtureTeam): string => {
    const config = {
      lastActiveTeamId: team.team,
      teams: Object.fromEntries(
        o.teams().map((t) => [t.team, { id: t.team, user_id: t.user, name: t.name ?? 'Team', token: tokenOf(t.team) }]),
      ),
    };
    return `<!doctype html><title>Slack</title><link rel="icon" href="data:,">
<div class="p-client" id="client">Slack</div>
<script>
// The client's own session: its token exists only in this page.
const TOKEN = ${JSON.stringify(tokenOf(team.team))};
localStorage.setItem('localConfig_v2', ${JSON.stringify(JSON.stringify(config))});
document.cookie = ${JSON.stringify(`d=${cookie}; path=/`)};
const body = new FormData();
body.append('token', TOKEN);
body.append('_x_reason', 'initial-data');
fetch('/api/client.userBoot?_x_id=fx-boot&slack_route=${team.team}&_x_version_ts=1', { method: 'POST', body, credentials: 'include' })
  .then((r) => r.json())
  .then((answer) => { document.getElementById('client').textContent = answer.ok ? 'ready' : 'signed out'; })
  .catch(() => undefined);
</script>`;
  };

  const route: FixtureRoute = async ({ provider, app, method, path, headers, body }) => {
    if (provider !== 'slack') return undefined;
    const url = new URL(path, 'http://fixture.invalid');
    const host = String(headers.host ?? '');
    if (app === 'emoji') {
      const credentials = headers.cookie !== undefined || headers.authorization !== undefined;
      emojiRequests.push({ path: url.pathname, credentials });
      calls.push(`GET ${url.pathname}`);
      if (url.pathname === '/T0001/blink.png')
        return { status: 302, headers: { location: 'http://elsewhere.localhost/blink.png' }, body: '' };
      if (/^\/T\d{4}\/[a-z_+-]+\.gif$/.test(url.pathname)) return { type: 'image/gif', body: SLACK_FIXTURE_EMOJI_GIF };
      return /^\/T\d{4}\/[a-z_+-]+\.png$/.test(url.pathname)
        ? { type: 'image/png', body: SLACK_FIXTURE_EMOJI }
        : { status: 404, body: '' };
    }
    if (app !== 'client') return undefined;
    const origin = `http://${host}`;
    const toSignIn: FixtureReply = {
      status: 302,
      headers: { location: `http://${host.replace(/^[^.]+\./, 'signin.')}/signin` },
      body: '',
    };
    const page = /^\/client\/(T[A-Z0-9]+)(?:\/.*)?$/.exec(url.pathname);
    if (method === 'GET' && page) {
      calls.push(`GET /client/${page[1]}`);
      const team = signedIn(page[1]!);
      return team ? html(clientPage(team)) : toSignIn;
    }
    const file = /^\/files-pri\/(T[A-Z0-9]+)-(F[A-Z0-9]+)\/download\/[^/]+$/.exec(url.pathname);
    if (method === 'GET' && file) {
      calls.push(`GET /files-pri/${file[1]}-${file[2]}`);
      const sent = String(headers.cookie ?? '')
        .split(/;\s*/)
        .includes(`d=${cookie}`);
      if (!sent || !signedIn(file[1]!))
        return { status: 302, headers: { location: toSignIn.headers!.location! }, body: '' };
      const bytes = workspace(file[1]!).files.get(file[2]!);
      return bytes
        ? { type: 'application/octet-stream', headers: { 'content-disposition': 'attachment' }, body: bytes }
        : { status: 404, body: '' };
    }
    const call = /^\/api\/([a-zA-Z.]+)$/.exec(url.pathname);
    if (method === 'POST' && call) {
      const name = call[1]!;
      const route = url.searchParams.get('slack_route') ?? '';
      calls.push(`${route || '-'} ${name}`);
      let form: URLSearchParams;
      try {
        const parsed = await new Response(body, {
          headers: { 'content-type': String(headers['content-type'] ?? 'application/x-www-form-urlencoded') },
        }).formData();
        form = new URLSearchParams();
        parsed.forEach((value, key) => form.append(key, typeof value === 'string' ? value : ''));
      } catch {
        return json({ ok: false, error: 'invalid_form_data' });
      }
      apiCalls.push({
        team: route,
        method: name,
        ...Object.fromEntries(
          (['channel', 'ts', 'oldest', 'latest'] as const).flatMap((k) => (form.get(k) ? [[k, form.get(k)!]] : [])),
        ),
      });
      const team = signedIn(route);
      if (!team || form.get('token') !== tokenOf(route)) return json({ ok: false, error: 'invalid_auth' });
      if (throttles > 0) {
        throttles--;
        return json({ ok: false, error: 'ratelimited' }, 429, { 'retry-after': String(retryAfter) });
      }
      return api(workspace(route), name, form, origin);
    }
    return undefined;
  };

  return {
    route,
    calls: () => [...calls],
    apiCalls: () => [...apiCalls],
    methodsOf: (team) => calls.filter((c) => c.startsWith(`${team} `)).map((c) => c.slice(team.length + 1)),
    token: tokenOf,
    cookie: () => cookie,
    workspace,
    emojiRequests: () => [...emojiRequests],
    setMalformed: (m) => void (malformed = m),
    throttle(count, seconds) {
      throttles = count;
      retryAfter = seconds;
    },
    stateChanges: () => changes,
    add(team, conversation, message) {
      const w = workspace(team);
      w.messages.set(conversation, [...(w.messages.get(conversation) ?? []), message]);
    },
    posts: (team) => [...(posted.get(team) ?? [])],
    setPostOutcome: (outcome) => void (postOutcome = outcome),
    setConversationAlias: (from, to) => void (to === null ? aliases.delete(from) : aliases.set(from, to)),
    reactions: (team, conversation, ts) =>
      (
        workspace(team)
          .messages.get(conversation)
          ?.find((m) => m.ts === ts)?.reactions ?? []
      ).map((r) => ({ name: r.name, users: [...r.users] })),
    setMessageFault(team, conversation, ts, fault) {
      const key = `${team}:${conversation}:${ts}`;
      if (fault === null) messageFaults.delete(key);
      else messageFaults.set(key, fault);
    },
    setHistoryFault(team, conversation, fault) {
      const key = `${team}:${conversation}`;
      if (fault === null) historyFaults.delete(key);
      else historyFaults.set(key, fault);
    },
  };
}

/** The sha256 of a buffer, in hex. */
export const fixtureSha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
