/**
 * Made-up answers of the Teams history read, in the shapes recorded on a real work account (import-full-teams-history,
 * tasks 1.15 and 1.18, 15 December 2026): the envelope `_metadata`, `messages`, `tenantId`; the metadata fields
 * `lastCompleteSegmentStartTime`, `lastCompleteSegmentEndTime`, `syncState` and `backwardLink` (only when an older page
 * exists); messages newest first; `id` a 13-digit string; `sequenceId` a number; a channel reply names its root post in
 * `rootMessageId` and in `conversationLink` (`…;messageid=<id>`).
 *
 * Every value here is made up: no real name, address, id, tenant id or message text.
 */

/** The tenant of the fixture account. */
export const FIXTURE_TENANT = 'f1f1f1f1-0000-4000-8000-000000000001';
/** A tenant that is not the fixture account's. */
export const OTHER_TENANT = 'f2f2f2f2-0000-4000-8000-000000000002';
/** A 1:1 chat with 3 pages of history. */
export const FIXTURE_CHAT = '19:fixture-member-a_fixture-member-b@unq.gbl.spaces';
/** A channel with 1 page: a root post and 1 reply. */
export const FIXTURE_CHANNEL = '19:fixture-channel-c@thread.tacv2';
/** A conversation that the fixture reads never ask for. */
export const OTHER_CHAT = '19:fixture-member-a_fixture-member-z@unq.gbl.spaces';
/** The chat-service region of the fixture addresses. */
export const FIXTURE_REGION = 'emea';

const AUTHOR = 'https://fixture.invalid/v1/users/ME/contacts/8:orgid:a0a0a0a0-0000-4000-8000-00000000000a';
const OTHER_AUTHOR = 'https://fixture.invalid/v1/users/ME/contacts/8:orgid:b0b0b0b0-0000-4000-8000-00000000000b';
const VIEW = 'msnp24Equivalent|supportsMessageProperties';

/** The compose times of the chat's 3 pages, newest first in each page. */
export const FIXTURE_PAGE_TIMES = {
  first: ['2026-12-12T10:00:00.000Z', '2026-12-11T10:00:00.000Z', '2026-12-10T10:00:00.000Z'],
  older: ['2026-11-20T10:00:00.000Z', '2026-11-19T10:00:00.000Z', '2026-11-18T10:00:00.000Z'],
  last: ['2026-06-02T10:00:00.000Z', '2026-06-01T10:00:00.000Z'],
} as const;

/** The messages path of `conversation` on `origin`, as the client encodes it. */
export function messagesPath(conversation: string, region: string = FIXTURE_REGION): string {
  return `/api/chatsvc/${region}/v1/users/ME/conversations/${encodeURIComponent(conversation)}/messages`;
}

/** An older-page link in the recorded form: the messages path with `startTime`, `pageSize`, `view` and `syncState`. */
export function backwardLink(
  origin: string,
  conversation: string,
  startTime: number,
  syncState: string,
  region: string = FIXTURE_REGION,
): string {
  const url = new URL(messagesPath(conversation, region), origin);
  url.searchParams.set('startTime', String(startTime));
  url.searchParams.set('pageSize', '200');
  url.searchParams.set('view', VIEW);
  url.searchParams.set('syncState', syncState);
  return url.href;
}

interface FixtureMessage {
  id: string;
  sequenceId: number;
  conversationid: string;
  conversationLink: string;
  type: 'Message';
  messagetype: 'Text' | 'RichText/Html';
  contenttype: 'text';
  content: string;
  from: string;
  version: string;
  composetime: string;
  originalarrivaltime: string;
  rootMessageId?: string;
}

/** A 13-digit id from the compose time: the recorded form, made-up value. */
const idAt = (time: string, n = 0): string => String(Date.parse(time) + n);

function message(conversation: string, time: string, sequenceId: number, text: string, from = AUTHOR): FixtureMessage {
  const id = idAt(time);
  return {
    id,
    sequenceId,
    conversationid: conversation,
    conversationLink: `https://fixture.invalid/v1/users/ME/conversations/${conversation}`,
    type: 'Message',
    messagetype: 'RichText/Html',
    contenttype: 'text',
    content: `<p>${text}</p>`,
    from,
    version: id,
    composetime: time,
    originalarrivaltime: time,
  };
}

function envelope(messages: FixtureMessage[], link: string | null, tenantId = FIXTURE_TENANT) {
  const times = messages.map((m) => Date.parse(m.composetime));
  return {
    _metadata: {
      lastCompleteSegmentStartTime: Math.min(...times),
      lastCompleteSegmentEndTime: Math.max(...times),
      syncState: 'fixture-sync-state-current',
      ...(link ? { backwardLink: link } : {}),
    },
    messages,
    tenantId,
  };
}

/** A fixture answer: the status, the response headers and the JSON body. */
export interface FixtureAnswer {
  status: number;
  headers?: Readonly<Record<string, string>>;
  json: unknown;
}

/**
 * The fixture answers for the Teams origin `origin` (the loopback test origin, or the real one in a pure parser test).
 * The chat has 3 pages: `first` (with `backwardLink`), `older` (with `backwardLink`) and `last` (no `backwardLink`).
 */
export function teamsHistoryFixture(origin: string) {
  const chat = (times: readonly string[], firstSequence: number, label: string) =>
    times.map((time, i) => message(FIXTURE_CHAT, time, firstSequence - i, `Fixture ${label} message ${i + 1}.`));
  const firstMessages = chat(FIXTURE_PAGE_TIMES.first, 8, 'first');
  const olderMessages = chat(FIXTURE_PAGE_TIMES.older, 5, 'older');
  const lastMessages = chat(FIXTURE_PAGE_TIMES.last, 2, 'last');
  const toOlder = backwardLink(
    origin,
    FIXTURE_CHAT,
    Date.parse(FIXTURE_PAGE_TIMES.first[2]),
    'fixture-sync-state-older',
  );
  const toLast = backwardLink(origin, FIXTURE_CHAT, Date.parse(FIXTURE_PAGE_TIMES.older[2]), 'fixture-sync-state-last');

  const root = message(FIXTURE_CHANNEL, '2026-12-09T09:00:00.000Z', 2, 'Fixture channel post.');
  const rootPost: FixtureMessage = {
    ...root,
    rootMessageId: root.id,
    conversationLink: `${root.conversationLink};messageid=${root.id}`,
  };
  const reply: FixtureMessage = {
    ...message(FIXTURE_CHANNEL, '2026-12-09T09:30:00.000Z', 3, 'Fixture channel reply.', OTHER_AUTHOR),
    rootMessageId: root.id,
    conversationLink: `${root.conversationLink};messageid=${root.id}`,
  };

  const json = (body: unknown): FixtureAnswer => ({ status: 200, json: body });
  return {
    /** The links of the chat's pages, as the answers carry them. */
    links: { toOlder, toLast },
    first: json(envelope(firstMessages, toOlder)),
    older: json(envelope(olderMessages, toLast)),
    last: json(envelope(lastMessages, null)),
    /** The channel: the reply first (newest first), then its root post. No older page. */
    channel: json(envelope([reply, rootPost], null)),
    /** A rate limit with a retry time in seconds, longer than the doubled pacing delay of 2 s. */
    throttled: {
      status: 429,
      headers: { 'retry-after': '7' },
      json: { errorCode: 'Throttled', message: 'Fixture rate limit.' },
    } satisfies FixtureAnswer,
    /** Access to the conversation is gone. */
    accessDenied: {
      status: 403,
      json: { errorCode: 'Forbidden', message: 'Fixture access denied.' },
    } satisfies FixtureAnswer,
    /** The first page of the chat, from another tenant. */
    otherTenant: json(envelope(firstMessages, toOlder, OTHER_TENANT)),
    /** The first page of the chat, with 1 message that names another conversation. */
    otherConversation: json(
      envelope([firstMessages[0]!, { ...firstMessages[1]!, conversationid: OTHER_CHAT }, firstMessages[2]!], toOlder),
    ),
    /** Not the history envelope: no tenant, and `messages` is not a list. */
    malformed: json({ _metadata: [], messages: 'fixture-not-a-list' }),
  };
}

export type TeamsHistoryFixture = ReturnType<typeof teamsHistoryFixture>;
