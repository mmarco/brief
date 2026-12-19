import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../../db';
import { TeamsStore, type TeamsBatch } from '../../db/teams/store';
import { getTeamsImportSettings, setTeamsImportChoice, setTeamsImportWindow } from '../../db/teams/teamsImportSettings';
import { connectTeamsAccount, pauseTeamsAccount, teamsSourceState } from '../../db/teams/teamsSourceAccounts';
import {
  TeamsHistoryNotObservedError,
  TeamsHistoryStopError,
  type TeamsHistoryClient,
  type TeamsHistoryClientOptions,
  type TeamsHistoryMessage,
  type TeamsHistoryPageStep,
} from '../../connectors/teams/browser/client';
import {
  historyScope,
  historyStream,
  parseHistoryCursor,
  parseHistoryPass,
  serializeHistoryCursor,
} from '../../source/teamsHistoryStreams';
import { readTeamsCache } from '../../connectors/teams/teamsCache';
import type { TeamsHistoryWork } from './backfill-protocol';
import { readSafetyCurrent, runTeamsBrowserHistory, type TeamsBrowserHistoryDeps } from './teamsBrowserHistory';

const tenant = '72f988bf-86f1-41af-91ab-2d7cd011db47';
const objectId = 'a0a0a0a0-0000-4000-8000-00000000000a';
const address = 'alex@example.org';
const accountKey = `${tenant}:${address}`;
const DAY = 86_400_000;
const NOW = Date.parse('2026-12-15T12:00:00.000Z');
const ORIGIN = 'https://teams.cloud.microsoft';
const A = '19:fixture-a@unq.gbl.spaces';
const B = '19:fixture-b@thread.v2';
const AUTHOR = 'https://fixture.invalid/v1/users/ME/contacts/8:orgid:b0b0b0b0-0000-4000-8000-00000000000b';

const link = (conversation: string, n: number) =>
  `${ORIGIN}/api/chatsvc/emea/v1/users/ME/conversations/${encodeURIComponent(conversation)}/messages?startTime=${n}&syncState=s${n}`;

function message(conversation: string, id: string, daysAgo: number, root?: string): TeamsHistoryMessage {
  const sentAt = NOW - daysAgo * DAY;
  return {
    id,
    conversation,
    author: AUTHOR,
    revision: sentAt,
    sentAt,
    deleted: false,
    body: `Fixture ${id}.`,
    ...(root ? { root } : {}),
  };
}

function page(messages: TeamsHistoryMessage[], older?: string): TeamsHistoryPageStep {
  return { kind: 'page', messages, unsupported: 0, ...(older ? { older } : {}) };
}

/** Pages of a conversation by the link that asks for them; `first` is the newest page. */
type Script = Map<string, Map<string, TeamsHistoryPageStep | Error>>;

interface Harness {
  db: Db;
  store: TeamsStore;
  work: TeamsHistoryWork;
  events: string[];
  reads: Array<{ conversation: string; from: string | undefined }>;
  script: Script;
  snapshot: Array<{ conversation: TeamsBatch['conversations'][number]; messages: TeamsBatch['messages'] }>;
  deps: Partial<TeamsBrowserHistoryDeps>;
  clock: { now: number };
  /** The options that the worker gave to the history client. */
  clientOptions: TeamsHistoryClientOptions[];
  open?: () => Promise<void>;
  /** The proof's view of the conversation store (design decision 4). */
  unread: UnreadState;
  /** The conversations of the proof's history reads, in order (`client.read`). */
  proofReads: string[];
  /** Called after each proof read, to move an unread position. */
  afterRead?: (conversation: string) => void;
  /** The waits of the worker, in milliseconds. */
  waits: number[];
  /** Called after each wait of the worker. */
  onWait?: (ms: number) => void;
  /** What the self-chat step of the cold load finds: true for 1 unique "(You)" result. */
  selfChatOpens: boolean;
}

interface UnreadState {
  /** Reads of the store before it is ready again after the cold load. */
  notReadyFor: number;
  selfChat: boolean;
  /** The selected chat with unread messages that the reader chooses (null: none). */
  test: string | null;
  controls: { chats: string[]; channels: string[] };
  channel: string | null;
  /** The digest of the unread position of each conversation. */
  digests: Map<string, string>;
  /** The unread-position field paths of a conversation; default `properties.consumptionhorizon`. */
  paths?: Map<string, string[]>;
  /** Snapshots that still change the test conversation's position (the cold store drifts). */
  drift: number;
  /** The arguments of each store read. */
  calls: Array<{ ids: string[] | null; among?: string[] }>;
}

let h: Harness;

function harness(): Harness {
  const db = open(':memory:');
  db.prepare("INSERT INTO microsoft_accounts VALUES(?,?,?,'work',null,0,0)").run(accountKey, address, tenant);
  db.prepare("INSERT INTO browser_accounts VALUES('microsoft',?,'connected',null,0,0)").run(accountKey);
  const store = new TeamsStore(db, accountKey);
  const events: string[] = [];
  const reads: Harness['reads'] = [];
  const script: Script = new Map();
  const clock = { now: NOW };
  const clientOptions: TeamsHistoryClientOptions[] = [];
  const identity = { url: `${ORIGIN}/v2/`, tenant, address, guest: false };
  const self: Harness = {
    db,
    store,
    work: undefined as never,
    events,
    reads,
    script,
    snapshot: [],
    clock,
    clientOptions,
    deps: {},
    unread: {
      notReadyFor: 0,
      selfChat: true,
      test: A,
      controls: { chats: ['19:control-1@thread.v2', '19:control-2@thread.v2'], channels: ['19:control@thread.tacv2'] },
      channel: '19:channel@thread.tacv2',
      digests: new Map(),
      drift: 0,
      calls: [],
    },
    proofReads: [],
    waits: [],
    selfChatOpens: true,
  };
  self.deps = {
    now: () => clock.now,
    principal: async () => ({ accountKey, address, tenant, objectId }),
    member: async () => {
      events.push('member');
      return { identity: async () => identity, close: async () => undefined };
    },
    selfChat: async () => {
      events.push('self-chat');
      return self.selfChatOpens;
    },
    cache: async () => {
      events.push('cache');
      return self.snapshot.map((s) => ({ conversation: { ...s.conversation }, messages: [...s.messages] }));
    },
    history: async (_page, o) => {
      events.push(`clear:cache-saved=${store.checkpoint('teams-cache') !== null}`);
      clientOptions.push(o);
      await o.load();
      await self.open?.();
      const client: TeamsHistoryClient = {
        cleared: ['indexeddb', 'cache_storage', 'service_workers'],
        read: async (conversation) => {
          events.push(`read:${conversation}`);
          self.proofReads.push(conversation);
          const step = script.get(conversation)?.get('first') ?? page([]);
          self.afterRead?.(conversation);
          if (step instanceof Error) throw step;
          return step.kind === 'page' ? { kind: 'page', messages: step.messages, unsupported: 0 } : step;
        },
        async *pages(conversation, p) {
          events.push(`pages:${conversation}`);
          reads.push({ conversation, from: p.from });
          let key = p.from ?? 'first';
          for (;;) {
            const step = script.get(conversation)?.get(key);
            if (!step) throw new Error(`fake-no-page:${key}`);
            if (step instanceof Error) throw step;
            if (step.kind === 'access-denied') {
              yield step;
              return;
            }
            const times = step.messages.map((m) => m.sentAt);
            const oldest = times.length ? Math.min(...times) : null;
            const done =
              oldest !== null && oldest <= p.since ? 'window' : step.older === undefined ? 'origin' : undefined;
            yield done ? { ...step, done } : step;
            if (done) return;
            key = step.older!;
          }
        },
      };
      return client;
    },
    wait: async (ms) => {
      self.waits.push(ms);
      clock.now += ms;
      self.onWait?.(ms);
    },
    positions: async (_page, args) => {
      const u = self.unread;
      u.calls.push({ ids: args.ids, ...(args.among ? { among: args.among } : {}) });
      events.push('positions');
      if (u.notReadyFor > 0) {
        u.notReadyFor -= 1;
        throw new Error('teams-cache-unavailable');
      }
      // The cold store drifts between the snapshots of the baseline.
      if (args.ids && u.drift > 0 && u.test) {
        u.drift -= 1;
        u.digests.set(u.test, `drift-${u.calls.length}`);
      }
      const field = (id: string) =>
        (u.paths?.get(id) ?? ['properties.consumptionhorizon']).map((path) => ({
          path,
          type: 'string',
          digest: u.digests.get(id) ?? `base-${id}`,
        }));
      const chosen = args.ids ? [] : [u.test, u.channel, ...u.controls.chats, ...u.controls.channels];
      const ids = (args.ids ?? chosen).filter((id): id is string => typeof id === 'string');
      const test = args.ids || !u.test || (args.among && !args.among.includes(u.test)) ? null : u.test;
      return {
        chats: 4,
        channels: 2,
        unreadChats: 3,
        readChats: 1,
        unknownChats: 0,
        selfChat: u.selfChat,
        fieldPaths: [{ path: 'properties.consumptionhorizon', type: 'string', count: 6 }],
        chat: test,
        channel: args.ids ? null : u.channel,
        controls: args.ids ? { chats: [], channels: [] } : u.controls,
        picks: Object.fromEntries(ids.map((id) => [id, field(id)])),
        lastMessages: {},
      };
    },
  };
  return self;
}

/** Saves the catalog through the cache pass's own path and selects `ids`. */
function select(ids: string[]): void {
  h.store.commit({
    accountKey,
    stream: 'seed',
    previous: null,
    next: 'seed-1',
    conversations: [
      { id: A, kind: 'direct', name: 'Fixture A' },
      { id: B, kind: 'group', name: 'Fixture B' },
    ],
    messages: [],
  });
  for (const id of ids) setTeamsImportChoice(h.db, accountKey, id, true);
  h.work = {
    accountKey,
    address,
    tenant,
    generation: connectTeamsAccount(h.db, accountKey).generation,
    ...getTeamsImportSettings(h.db, accountKey),
    browser: { account: { accountKey, provider: 'microsoft' }, origins: {} } as unknown as TeamsHistoryWork['browser'],
  };
}

function proven(): void {
  expect(h.store.putRunMarker('read-safety', 'read-safety:v1:2026-12-14T00:00:00.000Z')).toBe(true);
}

const run = (signal = new AbortController().signal) =>
  runTeamsBrowserHistory(h.db, h.work, signal, async (_browser, task) => task({} as never), h.deps);

const cursorOf = (conversation: string) => parseHistoryCursor(h.store.checkpoint(historyStream(conversation)));
const savedIds = (conversation: string) =>
  (
    h.db
      .prepare('SELECT message FROM teams_messages WHERE conversation=? ORDER BY timestamp DESC')
      .all(conversation) as Array<{ message: string }>
  ).map((r) => r.message);

/** A: 2 pages back to its first message. B: 1 page that reaches past the window start. */
function twoConversations(): void {
  h.script.set(
    A,
    new Map([
      ['first', page([message(A, 'a3', 1), message(A, 'a2', 2)], link(A, 2))],
      [link(A, 2), page([message(A, 'a1', 3)])],
    ]),
  );
  h.script.set(B, new Map([['first', page([message(B, 'b2', 5), message(B, 'b1', 400)], link(B, 9))]]));
}

it('reconciles a quiet stored chat after the cache commit before any history access', async () => {
  select([A]);
  const t = NOW - 1000;
  const sample = {
    id: A,
    kind: 'Chat',
    latest: String(t),
    at: t,
    horizon: t - 1 + ';' + NOW + ';0',
    bookmark: '',
    read: false,
  };
  h.deps.chatSamples = async () => [sample];
  const incoming = (at: number) => ({
    ...message(A, String(at), 0),
    sentAt: at,
    parent: null,
    mentions: [],
    files: [],
    reactions: [],
  });
  h.store.commit({
    accountKey,
    stream: historyStream(A),
    previous: null,
    next: serializeHistoryCursor({ v: 1, done: 'origin' }),
    conversations: [],
    messages: [incoming(t - 1)],
  });
  h.snapshot = [{ conversation: { id: A, kind: 'direct', name: 'Fixture A' }, messages: [incoming(t)] }];
  await run();
  const reads = () =>
    h.db
      .prepare('SELECT read FROM chat_read_observations JOIN teams_messages USING(record_id) ORDER BY timestamp')
      .pluck()
      .all();
  expect(reads()).toEqual([1, 0]);
  h.snapshot = [{ conversation: { id: A, kind: 'direct', name: 'Fixture A' }, messages: [] }];
  h.clock.now += 1000;
  sample.horizon = t + ';' + NOW + ';0';
  sample.read = true;
  await run();
  expect(reads()).toEqual([1, 1]);
  expect(h.reads).toHaveLength(0);
});

beforeEach(() => {
  h = harness();
});
afterEach(() => h.db.close());

describe('the Teams history worker: per-conversation streams', () => {
  it.each(['recover', 'timeout', 'changed'] as const)(
    'bounds a cache identity timeout and verifies the account again: %s',
    async (scenario) => {
      select([A, B]);
      proven();
      twoConversations();
      h.snapshot = [{ conversation: { id: A, kind: 'direct', name: 'Fixture' }, messages: [] }];
      const member = h.deps.member!;
      let checks = 0;
      h.deps.member = async (...args) => {
        const opened = await member(...args);
        return {
          ...opened,
          identity: async () => {
            checks++;
            if (checks === 3 || (checks > 3 && scenario === 'timeout'))
              throw Object.assign(new Error('private text'), { name: 'TimeoutError' });
            if (checks > 3 && scenario === 'changed') return null;
            return opened.identity();
          },
        };
      };
      const result = await run();
      if (scenario === 'recover') {
        expect(result.complete).toBe(true);
        expect(h.store.checkpoint('teams-cache')).not.toBeNull();
      } else {
        expect(checks).toBe(4);
        expect(result.complete).toBe(false);
        expect(h.store.checkpoint('teams-cache')).toBeNull();
      }
    },
  );

  it('runs and commits the cache pass on the store as found before the history client clears the stores', async () => {
    select([A, B]);
    proven();
    twoConversations();
    h.snapshot = [
      {
        conversation: { id: A, kind: 'direct', name: 'Fixture A' },
        messages: [
          {
            id: 'cached',
            conversation: A,
            author: '8:orgid:b0b0b0b0-0000-4000-8000-00000000000b',
            body: 'Cached.',
            sentAt: NOW - DAY / 2,
            revision: 1,
            parent: null,
            deleted: false,
            mentions: [],
            files: [],
            reactions: [],
          },
        ],
      },
    ];
    await run();
    expect(h.events.slice(0, 3)).toEqual(['member', 'cache', 'clear:cache-saved=true']);
    expect(savedIds(A)).toContain('cached');
  });

  it('opens the history client only when at least one selected conversation is incomplete', async () => {
    select([A, B]);
    proven();
    for (const id of [A, B])
      h.store.commit({
        accountKey,
        stream: historyStream(id),
        previous: null,
        next: serializeHistoryCursor({ v: 1, done: 'origin' }),
        conversations: [],
        messages: [],
      });
    expect(await run()).toMatchObject({ complete: true });
    expect(h.events.some((e) => e.startsWith('clear'))).toBe(false);
    expect(h.reads).toEqual([]);
  });

  it('sends no history request and reads the cache only while no read-safety proof is stored', async () => {
    select([A, B]);
    twoConversations();
    // No proof is stored, and the proof cannot finish: the store never fills again after the cold load.
    h.unread.notReadyFor = Number.POSITIVE_INFINITY;
    expect(await run()).toMatchObject({ complete: false, errorCode: 'teams-read-safety-unverified' });
    expect(h.proofReads).toEqual([]);
    expect(h.reads).toEqual([]);
    expect(h.store.checkpoint('read-safety')).toBeNull();
  });

  it('reads 1 stream per incomplete selected conversation, most recently active first, with 1 cold load', async () => {
    select([A, B]);
    proven();
    twoConversations();
    // B has the newest saved message.
    h.store.commit({
      accountKey,
      stream: 'seed',
      previous: 'seed-1',
      next: 'seed-2',
      conversations: [],
      messages: [
        {
          id: 'b-new',
          conversation: B,
          author: '8:orgid:b0b0b0b0-0000-4000-8000-00000000000b',
          body: 'New.',
          sentAt: NOW - 60_000,
          revision: 1,
          parent: null,
          deleted: false,
          mentions: [],
          files: [],
          reactions: [],
        },
      ],
    });
    expect(await run()).toMatchObject({ complete: true });
    expect(h.reads.map((r) => r.conversation)).toEqual([B, A]);
    expect(h.events.filter((e) => e.startsWith('clear'))).toHaveLength(1);
  });

  it('commits the messages of each page with its cursor', async () => {
    select([A, B]);
    proven();
    twoConversations();
    expect(await run()).toMatchObject({ complete: true });
    expect(savedIds(A)).toEqual(['a3', 'a2', 'a1']);
    expect(cursorOf(A)).toEqual({ v: 1, oldest: NOW - 3 * DAY, done: 'origin' });
    // B: the page reached the window start. The message before the window is not saved, and the link stays for a
    // longer window.
    const windowStart = NOW - h.work.windowDays * DAY;
    expect(savedIds(B)).toEqual(['b2']);
    expect(cursorOf(B)).toEqual({ v: 1, link: link(B, 9), oldest: NOW - 5 * DAY, done: 'window', start: windowStart });
  });

  it('gives a saved older-page link to the client, which guards it again before it requests it', async () => {
    select([A]);
    proven();
    twoConversations();
    h.store.commit({
      accountKey,
      stream: historyStream(A),
      previous: null,
      next: serializeHistoryCursor({ v: 1, link: link(A, 2), oldest: NOW - 2 * DAY }),
      conversations: [],
      messages: [],
    });
    expect(await run()).toMatchObject({ complete: true });
    expect(h.reads).toEqual([{ conversation: A, from: link(A, 2) }]);
    expect(savedIds(A)).toEqual(['a1']);
    expect(cursorOf(A)).toEqual({ v: 1, oldest: NOW - 3 * DAY, done: 'origin' });
  });

  it('after a stop between 2 conversations, the next run reads only the incomplete one from its saved position', async () => {
    select([A, B]);
    proven();
    twoConversations();
    // B is older than A, so A is read first. B's second page fails with an interrupted call.
    h.script.set(
      B,
      new Map<string, TeamsHistoryPageStep | Error>([
        ['first', page([message(B, 'b3', 4)], link(B, 3))],
        [link(B, 3), new Error('in-page-call-timeout')],
      ]),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(await run()).toMatchObject({ complete: false, errorCode: 'teams-history-interrupted' });
      expect(warn).toHaveBeenCalledWith('[teams-history] stage=pages reason=timeout');
    } finally {
      warn.mockRestore();
    }
    expect(cursorOf(A)?.done).toBe('origin');
    expect(cursorOf(B)).toEqual({ v: 1, link: link(B, 3), oldest: NOW - 4 * DAY });
    h.reads.length = 0;
    h.script.get(B)!.set(link(B, 3), page([message(B, 'b2', 5), message(B, 'b1', 400)]));
    expect(await run()).toMatchObject({ complete: true });
    expect(h.reads).toEqual([{ conversation: B, from: link(B, 3) }]);
    expect(savedIds(A)).toEqual(['a3', 'a2', 'a1']);
  });

  it('continues to the history read from the saved catalog when the cache pass finds an empty store', async () => {
    select([A, B]);
    proven();
    twoConversations();
    h.store.commit({
      accountKey,
      stream: 'seed',
      previous: 'seed-1',
      next: 'seed-2',
      conversations: [],
      messages: [
        {
          id: 'kept',
          conversation: A,
          author: '8:orgid:b0b0b0b0-0000-4000-8000-00000000000b',
          body: 'Kept.',
          sentAt: NOW - 10 * DAY,
          revision: 1,
          parent: null,
          deleted: false,
          mentions: [],
          files: [],
          reactions: [],
        },
      ],
    });
    // A cleared client that the last run left before it filled its store again.
    h.deps.cache = async (_page, held, selected, current, since) => {
      h.events.push('cache');
      // The real reader, on a page whose evaluate fails as Playwright reports a page error: with its own prefix.
      const page = {
        evaluate: async () => {
          throw new Error('page.evaluate: Error: teams-cache-unavailable\n    at eval (eval at evaluate :3:9)');
        },
      };
      return readTeamsCache(page as never, held, selected, current, since);
    };
    expect(await run()).toMatchObject({ complete: true });
    expect(savedIds(A)).toContain('kept');
    expect(h.db.prepare('SELECT count(*) FROM teams_conversations WHERE accessible=1').pluck().get()).toBe(2);
    // An empty snapshot is the same case.
    h.deps.cache = async () => [];
    for (const id of [A, B]) h.db.prepare('DELETE FROM teams_checkpoints WHERE stream=?').run(historyStream(id));
    expect(await run()).toMatchObject({ complete: true });
    expect(savedIds(A)).toContain('kept');
  });

  it('ends as before when the cache pass finds no store and the account has no saved catalog', async () => {
    select([A]);
    proven();
    h.db.prepare('DELETE FROM teams_conversations WHERE conversation=?').run(B);
    h.db.prepare('DELETE FROM teams_import_choices').run();
    h.db.prepare('DELETE FROM teams_conversations').run();
    h.work = { ...h.work, selected: [], importAll: true };
    h.deps.cache = async () => [];
    expect(await run()).toMatchObject({ complete: false, errorCode: 'teams-incomplete-page' });
  });
});

describe('the Teams history worker: run result and stops', () => {
  it('uses the selection rule of Settings: a conversation that Brief can no longer read is not eligible and not counted', async () => {
    select([A, B]);
    proven();
    twoConversations();
    // B is selected and saved, but access to it is gone. Its script has no page: any read of it fails the test.
    h.script.delete(B);
    h.db.prepare('UPDATE teams_conversations SET accessible=0 WHERE conversation=?').run(B);
    expect(await run()).toMatchObject({ complete: true });
    expect(h.reads.map((r) => r.conversation)).toEqual([A]);
    expect(teamsSourceState(h.db, accountKey, h.clock.now)).toMatchObject({ selectedCount: 1, completeCount: 1 });
    // The next run clears nothing for B.
    h.clock.now += 300_000;
    expect(await run()).toMatchObject({ complete: true });
    expect(h.events.filter((e) => e.startsWith('clear'))).toHaveLength(1);
  });

  it('is complete only when every selected conversation is complete, and partial otherwise', async () => {
    select([A, B]);
    proven();
    twoConversations();
    h.script.set(B, new Map([['first', new TeamsHistoryStopError('shape')]]));
    expect(await run()).toMatchObject({ complete: false, outcome: 'partial', errorCode: 'teams-partial' });
    expect(cursorOf(A)?.done).toBe('origin');
    // Once B is complete too, the run is complete (after B's retry time, design decision 9).
    h.clock.now = NOW + 3_600_000;
    twoConversations();
    expect(await run()).toMatchObject({ complete: true });
    expect(cursorOf(B)?.done).toBe('window');
  });

  it('ends as partial with the cache pass committed when the page sends no request to observe', async () => {
    select([A]);
    proven();
    h.snapshot = [
      {
        conversation: { id: A, kind: 'direct', name: 'Fixture A' },
        messages: [
          {
            id: 'cached',
            conversation: A,
            author: '8:orgid:b0b0b0b0-0000-4000-8000-00000000000b',
            body: 'Cached.',
            sentAt: NOW - DAY,
            revision: 1,
            parent: null,
            deleted: false,
            mentions: [],
            files: [],
            reactions: [],
          },
        ],
      },
    ];
    h.deps.history = async () => {
      h.events.push('clear');
      throw new TeamsHistoryNotObservedError();
    };
    expect(await run()).toMatchObject({ complete: false, errorCode: 'teams-partial' });
    expect(savedIds(A)).toEqual(['cached']);
    expect(h.store.checkpoint('teams-cache')).not.toBeNull();
    expect(cursorOf(A)).toBeNull();
  });

  it('keeps the checkpoint of a conversation whose page fails validation and continues with the others', async () => {
    select([A, B]);
    proven();
    twoConversations();
    h.script.get(A)!.set(link(A, 2), new TeamsHistoryStopError('shape'));
    expect(await run()).toMatchObject({ complete: false, errorCode: 'teams-partial' });
    expect(cursorOf(A)).toMatchObject({ link: link(A, 2), oldest: NOW - 2 * DAY });
    expect(cursorOf(A)?.done).toBeUndefined();
    expect(savedIds(A)).toEqual(['a3', 'a2']);
    expect(cursorOf(B)?.done).toBe('window');
  });

  it('stops only the conversation whose saved positions repeat (teams-cursor), and continues with the others', async () => {
    select([A, B]);
    proven();
    twoConversations();
    // A's pages lead back to a position that was saved already: the driver refuses the repeated cursor.
    h.script.set(
      A,
      new Map([
        ['first', page([message(A, 'a3', 1), message(A, 'a2', 2)], link(A, 2))],
        [link(A, 2), page([message(A, 'a2', 2)], link(A, 3))],
        [link(A, 3), page([message(A, 'a2', 2)], link(A, 2))],
      ]),
    );
    expect(await run()).toMatchObject({ complete: false, errorCode: 'teams-partial' });
    expect(cursorOf(A)?.stop).toMatchObject({ reason: 'link', attempts: 1 });
    expect(cursorOf(B)?.done).toBe('window');
  });

  it('ends the pass as partial when the observed request is gone, and keeps the progress of the pass', async () => {
    select([A, B]);
    proven();
    twoConversations();
    h.script.set(B, new Map([['first', new TeamsHistoryNotObservedError()]]));
    expect(await run()).toMatchObject({ complete: false, errorCode: 'teams-partial' });
    expect(cursorOf(A)?.done).toBe('origin');
    // B did nothing wrong: it gets no stop, and the pass made progress with A.
    expect(cursorOf(B)).toBeNull();
    expect(parseHistoryPass(h.store.checkpoint('history-pass'))).toMatchObject({ attempts: 0 });
  });

  it('reports access loss for an access-denied answer and deletes nothing', async () => {
    select([A, B]);
    proven();
    twoConversations();
    h.script.get(A)!.set(link(A, 2), { kind: 'access-denied' });
    // Premise changed (review fix 3): a conversation whose access is gone is not counted, so it no longer keeps the run
    // partial. Before, this run ended as teams-partial.
    expect(await run()).toMatchObject({ complete: true });
    expect(h.db.prepare('SELECT accessible FROM teams_conversations WHERE conversation=?').pluck().get(A)).toBe(0);
    expect(savedIds(A)).toEqual(['a3', 'a2']);
    expect(cursorOf(A)).toMatchObject({ link: link(A, 2), oldest: NOW - 2 * DAY });
    expect(cursorOf(B)?.done).toBe('window');
  });
});

describe('the Teams history worker: the self-chat step of the cold load (design decision 8)', () => {
  it('opens the member page, checks the identity and then opens the self-chat, before the properties request', async () => {
    select([A, B]);
    proven();
    twoConversations();
    const member = h.deps.member!;
    h.deps.member = async (...args) => {
      const opened = await member(...args);
      return {
        identity: async () => {
          h.events.push('identity');
          return opened.identity();
        },
        close: opened.close,
      };
    };
    expect(await run()).toMatchObject({ complete: true });
    const load = h.events.slice(h.events.findIndex((e) => e.startsWith('clear')) + 1);
    expect(load.slice(0, 3)).toEqual(['member', 'identity', 'self-chat']);
    expect(h.events.filter((e) => e === 'self-chat')).toHaveLength(1);
  });

  it('ends the pass as "no observed request" with no progress when the self-chat result is not unique', async () => {
    select([A, B]);
    proven();
    twoConversations();
    h.selfChatOpens = false;
    expect(await run()).toMatchObject({ complete: false, errorCode: 'teams-partial' });
    expect(h.reads).toEqual([]);
    expect(h.proofReads).toEqual([]);
    expect(cursorOf(A)).toBeNull();
    expect(parseHistoryPass(h.store.checkpoint('history-pass'))).toMatchObject({
      attempts: 1,
      retryAt: NOW + 3_600_000,
    });
  });
});

describe('the Teams history worker: bounds of the cold clear (design decision 9)', () => {
  const HOUR = 3_600_000;
  const clears = () => h.events.filter((e) => e.startsWith('clear')).length;
  /** A complete, and B stopped at its older page with `stop`. */
  function stopB(stop: TeamsHistoryPageStep | Error): void {
    twoConversations();
    h.script.set(
      B,
      new Map<string, TeamsHistoryPageStep | Error>([
        ['first', page([message(B, 'b3', 4)], link(B, 3))],
        [link(B, 3), stop],
      ]),
    );
  }
  const scopeNow = () => historyScope(h.work.windowDays, h.work.selected);

  // Premise changed (review fix 3): an access-denied stop sets `accessible=0`, so the conversation is no longer eligible
  // or counted. Its own test below keeps the position, the reason and the clears of the earlier loop variant; the run
  // results are complete instead of partial, and no retry reads it.
  it('keeps the position and the reason of an access-denied stop, and clears nothing for it, before or after its retry time', async () => {
    select([A, B]);
    proven();
    stopB({ kind: 'access-denied' });
    expect(await run()).toMatchObject({ complete: true });
    expect(cursorOf(B)).toEqual({
      v: 1,
      link: link(B, 3),
      oldest: NOW - 4 * DAY,
      stop: { reason: 'access-denied', at: NOW, attempts: 1, retryAt: NOW + HOUR, scope: scopeNow() },
    });
    expect(savedIds(B)).toEqual(['b3']);
    expect(clears()).toBe(1);
    for (const at of [NOW + HOUR - 1, NOW + HOUR, NOW + 3 * HOUR]) {
      h.clock.now = at;
      h.reads.length = 0;
      expect(await run()).toMatchObject({ complete: true });
      expect(clears()).toBe(1);
      expect(h.reads).toEqual([]);
    }
  });

  for (const [reason, stop] of [
    ['shape', new TeamsHistoryStopError('shape')],
    ['throttled', new TeamsHistoryStopError('throttled')],
  ] as const) {
    it(`keeps the position and the reason of a ${reason} stop, and clears nothing for it before its retry time`, async () => {
      select([A, B]);
      proven();
      stopB(stop);
      expect(await run()).toMatchObject({ complete: false, errorCode: 'teams-partial' });
      expect(cursorOf(B)).toEqual({
        v: 1,
        link: link(B, 3),
        oldest: NOW - 4 * DAY,
        stop: { reason, at: NOW, attempts: 1, retryAt: NOW + HOUR, scope: scopeNow() },
      });
      expect(savedIds(B)).toEqual(['b3']);
      expect(clears()).toBe(1);
      // Before the retry time: no cold clear, the cache pass only, still partial.
      h.clock.now = NOW + HOUR - 1;
      h.reads.length = 0;
      expect(await run()).toMatchObject({ complete: false, outcome: 'waiting', errorCode: 'teams-waiting' });
      expect(clears()).toBe(1);
      expect(h.reads).toEqual([]);
      expect(h.events.filter((e) => e === 'cache')).toHaveLength(2);
      // A second stop doubles the wait.
      h.clock.now = NOW + HOUR;
      expect(await run()).toMatchObject({ complete: false, errorCode: 'teams-partial' });
      expect(clears()).toBe(2);
      expect(h.reads).toEqual([{ conversation: B, from: link(B, 3) }]);
      expect(cursorOf(B)?.stop).toMatchObject({ reason, attempts: 2, retryAt: NOW + 3 * HOUR });
      // After the retry time it is read from its saved position, and the stop is removed.
      h.clock.now = NOW + 3 * HOUR;
      h.script.get(B)!.set(link(B, 3), page([message(B, 'b2', 5), message(B, 'b1', 400)]));
      h.reads.length = 0;
      expect(await run()).toMatchObject({ complete: true });
      expect(h.reads).toEqual([{ conversation: B, from: link(B, 3) }]);
      expect(cursorOf(B)?.stop).toBeUndefined();
      expect(cursorOf(B)?.done).toBe('origin');
    });
  }

  it('reads from the newest page again after 2 status stops on the same saved link', async () => {
    select([A, B]);
    proven();
    stopB(new TeamsHistoryStopError('status'));
    await run();
    expect(cursorOf(B)).toMatchObject({ link: link(B, 3), stop: { reason: 'status', attempts: 1 } });
    h.clock.now = NOW + HOUR;
    h.reads.length = 0;
    await run();
    expect(h.reads).toEqual([{ conversation: B, from: link(B, 3) }]);
    expect(cursorOf(B)?.link).toBeUndefined();
    expect(cursorOf(B)).toMatchObject({ oldest: NOW - 4 * DAY, stop: { reason: 'status', attempts: 2 } });
    // After the retry time the read starts at the newest page, not at the link that failed twice.
    h.clock.now = NOW + 3 * HOUR;
    h.reads.length = 0;
    h.script.get(B)!.set(link(B, 3), page([message(B, 'b2', 5), message(B, 'b1', 400)]));
    expect(await run()).toMatchObject({ complete: true });
    expect(h.reads).toEqual([{ conversation: B, from: undefined }]);
    expect(savedIds(B)).toEqual(['b3', 'b2']);
    expect(cursorOf(B)?.done).toBe('origin');
    expect(cursorOf(B)?.stop).toBeUndefined();
  });

  it('makes a stopped conversation eligible at once when the selection or the window changes', async () => {
    select([A, B]);
    proven();
    stopB(new TeamsHistoryStopError('shape'));
    await run();
    expect(clears()).toBe(1);
    // Another window: a new scope.
    setTeamsImportWindow(h.db, accountKey, 730);
    h.work = { ...h.work, ...getTeamsImportSettings(h.db, accountKey) };
    h.clock.now = NOW + 60_000;
    await run();
    expect(clears()).toBe(2);
    expect(cursorOf(B)?.stop).toMatchObject({ attempts: 1, scope: scopeNow() });
    // Another selection: a new scope again.
    setTeamsImportChoice(h.db, accountKey, A, false);
    h.work = { ...h.work, ...getTeamsImportSettings(h.db, accountKey) };
    h.clock.now = NOW + 120_000;
    await run();
    expect(clears()).toBe(3);
    expect(cursorOf(B)?.stop).toMatchObject({ attempts: 1, scope: scopeNow() });
  });

  it('delays the next pass after a pass with no progress, and clears again after a pass with progress', async () => {
    select([A, B]);
    proven();
    twoConversations();
    const realHistory = h.deps.history!;
    h.deps.history = async () => {
      h.events.push('clear');
      throw new TeamsHistoryNotObservedError();
    };
    expect(await run()).toMatchObject({ complete: false, errorCode: 'teams-partial' });
    expect(parseHistoryPass(h.store.checkpoint('history-pass'))).toEqual({
      v: 1,
      attempts: 1,
      at: NOW,
      retryAt: NOW + HOUR,
      scope: scopeNow(),
    });
    h.clock.now = NOW + HOUR - 1;
    expect(await run()).toMatchObject({ complete: false, outcome: 'waiting', errorCode: 'teams-waiting' });
    expect(clears()).toBe(1);
    // After the retry time the pass runs again. A's first page is progress; B then fails with an interrupted call.
    h.clock.now = NOW + HOUR;
    h.deps.history = realHistory;
    h.script.set(B, new Map([['first', new Error('in-page-call-timeout')]]));
    expect(await run()).toMatchObject({ complete: false, errorCode: 'teams-history-interrupted' });
    expect(clears()).toBe(2);
    expect(parseHistoryPass(h.store.checkpoint('history-pass'))).toMatchObject({ attempts: 0 });
    // A pass with progress lets the next pass start on the normal repeat.
    h.clock.now = NOW + HOUR + 300_000;
    twoConversations();
    expect(await run()).toMatchObject({ complete: true });
    expect(clears()).toBe(3);
  });

  it('counts an interrupted pass with no committed page as no progress, and a stop marker as no progress', async () => {
    select([B]);
    proven();
    h.script.set(B, new Map([['first', new TeamsHistoryStopError('shape')]]));
    expect(await run()).toMatchObject({ complete: false, errorCode: 'teams-partial' });
    expect(cursorOf(B)?.stop?.reason).toBe('shape');
    expect(parseHistoryPass(h.store.checkpoint('history-pass'))).toMatchObject({ attempts: 1 });
  });

  it('writes no pass state for a run that the user stopped', async () => {
    select([A, B]);
    proven();
    twoConversations();
    const controller = new AbortController();
    h.open = async () => controller.abort();
    await run(controller.signal);
    expect(h.store.checkpoint('history-pass')).toBeNull();
  });

  it('clears nothing while another Microsoft account of the shared profile has Teams turned on', async () => {
    select([A, B]);
    proven();
    twoConversations();
    // The cold clear empties the Teams client stores of every Microsoft account in Brief's browser profile.
    const other = `${tenant}:sam@example.org`;
    h.db.prepare("INSERT INTO microsoft_accounts VALUES(?,?,?,'work',null,0,0)").run(other, 'sam@example.org', tenant);
    connectTeamsAccount(h.db, other);
    expect(await run()).toMatchObject({ complete: false, errorCode: 'teams-history-shared-profile' });
    expect(clears()).toBe(0);
    expect(h.events).toContain('cache');
    expect(h.reads).toEqual([]);
    expect(h.store.checkpoint('history-pass')).toBeNull();
    // With Teams turned off for the other account, the history pass runs again.
    pauseTeamsAccount(h.db, other);
    expect(await run()).toMatchObject({ complete: true });
    expect(clears()).toBe(1);
  });
});

describe('the Teams history worker: the unread-position proof (design decision 4)', () => {
  const SELF_CHAT = '48:notes';
  /** The events of the proof and the read, without the cache pass. */
  const after = (marker: string) => h.events.slice(h.events.indexOf(marker));

  it('waits for a ready store, settles the baseline, reads 1 page of the self-chat and of the test chat, and stores the proof', async () => {
    select([A, B]);
    twoConversations();
    h.unread.notReadyFor = 2;
    h.unread.drift = 3;
    expect(await run()).toMatchObject({ complete: true });
    // The store is read until it is ready (5 s apart), then the baseline every 10 s until 2 snapshots are identical.
    expect(h.waits.slice(0, 2)).toEqual([5_000, 5_000]);
    const baselineWaits = h.waits.slice(2).filter((ms) => ms === 10_000);
    expect(baselineWaits.length).toBeGreaterThanOrEqual(3);
    // No history request before the baseline settled: the first read comes after the last baseline wait.
    const firstRead = h.events.findIndex((e) => e.startsWith('read:') || e.startsWith('pages:'));
    expect(firstRead).toBeGreaterThan(h.events.lastIndexOf('positions', firstRead) - 1);
    expect(h.proofReads).toEqual([SELF_CHAT, A]);
    // The comparison: at once, then after 20 s.
    expect(h.waits).toContain(20_000);
    expect(h.waits.indexOf(20_000)).toBeGreaterThan(h.waits.lastIndexOf(10_000));
    expect(h.store.checkpoint('read-safety')).toBe(
      `read-safety:v1:${new Date(h.clock.now).toISOString().slice(0, 10)}`,
    );
    // The test chat is chosen among the selection; the controls and the other channel are in the baseline.
    expect(h.unread.calls.find((c) => c.ids === null && c.among)?.among).toEqual([A, B]);
    const baselineIds = h.unread.calls.find((c) => c.ids && c.ids.includes(A))?.ids ?? [];
    expect([...baselineIds].sort()).toEqual(
      [
        A,
        '19:control-1@thread.v2',
        '19:control-2@thread.v2',
        '19:channel@thread.tacv2',
        '19:control@thread.tacv2',
      ].sort(),
    );
    // The history read of the same run follows the proof, with the same cold load.
    expect(after(`read:${A}`).some((e) => e.startsWith('pages:'))).toBe(true);
    expect(h.events.filter((e) => e.startsWith('clear'))).toHaveLength(1);
    // The next run uses the stored proof: no proof read.
    h.proofReads.length = 0;
    h.clock.now += 300_000;
    for (const id of [A, B]) h.db.prepare('DELETE FROM teams_checkpoints WHERE stream=?').run(historyStream(id));
    expect(await run()).toMatchObject({ complete: true });
    expect(h.proofReads).toEqual([]);
  });

  it('fails as store-not-ready after 24 reads, and sends no history request', async () => {
    select([A]);
    twoConversations();
    h.unread.notReadyFor = 24;
    expect(await run()).toMatchObject({ complete: false, errorCode: 'teams-read-safety-unverified' });
    expect(h.waits.filter((ms) => ms === 5_000)).toHaveLength(23);
    expect(h.proofReads).toEqual([]);
    expect(h.reads).toEqual([]);
    expect(h.store.checkpoint('read-safety')).toBeNull();
    // A failed proof is a pass with no progress (design decision 9).
    expect(parseHistoryPass(h.store.checkpoint('history-pass'))).toMatchObject({ attempts: 1 });
  });

  it('fails as store-not-settled after 18 snapshots, and sends no history request', async () => {
    select([A]);
    twoConversations();
    h.unread.drift = Number.POSITIVE_INFINITY;
    expect(await run()).toMatchObject({ complete: false, errorCode: 'teams-read-safety-unverified' });
    expect(h.waits.filter((ms) => ms === 10_000)).toHaveLength(17);
    expect(h.proofReads).toEqual([]);
    expect(h.reads).toEqual([]);
    expect(h.store.checkpoint('read-safety')).toBeNull();
  });

  for (const [when, control] of [
    ['at once', false],
    ['after the settle wait', false],
    ['with a control', true],
  ] as const) {
    it(`fails when the test chat's position changes ${when}${control ? ' too' : ''}, and sends no further history request`, async () => {
      select([A, B]);
      twoConversations();
      h.afterRead = (conversation) => {
        if (conversation !== A) return;
        if (when === 'after the settle wait') {
          // The store changes later: after the comparison at once.
          h.onWait = (ms) => {
            if (ms === 20_000) h.unread.digests.set(A, 'moved');
          };
        } else h.unread.digests.set(A, 'moved');
        if (control) h.unread.digests.set('19:control-1@thread.v2', 'moved');
      };
      expect(await run()).toMatchObject({ complete: false, errorCode: 'teams-read-safety-unverified' });
      expect(h.proofReads).toEqual([SELF_CHAT, A]);
      expect(h.reads).toEqual([]);
      expect(h.store.checkpoint('read-safety')).toBeNull();
    });
  }

  it('fails when the baseline of the test chat has no read-horizon field, and sends no history request', async () => {
    select([A, B]);
    twoConversations();
    // Fields that the reader finds, but none of them is the read position.
    h.unread.paths = new Map([[A, ['threadProperties.isRead', 'threadProperties.retentionHorizon']]]);
    expect(await run()).toMatchObject({ complete: false, errorCode: 'teams-read-safety-unverified' });
    expect(h.proofReads).toEqual([]);
    expect(h.reads).toEqual([]);
    expect(h.store.checkpoint('read-safety')).toBeNull();
    // With the bookmark horizon alone the proof can pass.
    h.unread.paths = new Map([[A, ['properties.consumptionHorizonBookmark', 'threadProperties.isRead']]]);
    h.clock.now += 2 * 3_600_000;
    expect(await run()).toMatchObject({ complete: true });
    expect(h.store.checkpoint('read-safety')).toMatch(/^read-safety:v1:/);
  });

  it('fails when no selected conversation has unread messages, and sends no history request', async () => {
    select([A, B]);
    twoConversations();
    h.unread.test = '19:not-selected@thread.v2';
    expect(await run()).toMatchObject({ complete: false, errorCode: 'teams-read-safety-unverified' });
    expect(h.proofReads).toEqual([]);
    expect(h.reads).toEqual([]);
  });

  it('fails when a proof read stops, and stores nothing', async () => {
    select([A, B]);
    twoConversations();
    h.script.get(A)!.set('first', new TeamsHistoryStopError('shape'));
    expect(await run()).toMatchObject({ complete: false, errorCode: 'teams-read-safety-unverified' });
    expect(h.proofReads).toEqual([SELF_CHAT, A]);
    expect(h.reads).toEqual([]);
    expect(h.store.checkpoint('read-safety')).toBeNull();
  });

  it('repeats the proof when the stored proof is older than 30 days, and keeps a proof of 30 days or less', async () => {
    select([A, B]);
    twoConversations();
    // NOW is 2026-12-15. 29 days: the stored proof stays valid.
    h.store.putRunMarker('read-safety', 'read-safety:v1:2026-11-16');
    expect(await run()).toMatchObject({ complete: true });
    expect(h.proofReads).toEqual([]);
    expect(h.store.checkpoint('read-safety')).toBe('read-safety:v1:2026-11-16');
    // 31 days: the proof runs again and stores today's date.
    for (const id of [A, B]) h.db.prepare('DELETE FROM teams_checkpoints WHERE stream=?').run(historyStream(id));
    h.store.putRunMarker('read-safety', 'read-safety:v1:2026-11-14');
    h.clock.now += 300_000;
    expect(await run()).toMatchObject({ complete: true });
    expect(h.proofReads).toEqual([SELF_CHAT, A]);
    expect(h.store.checkpoint('read-safety')).toBe(
      `read-safety:v1:${new Date(h.clock.now).toISOString().slice(0, 10)}`,
    );
    // A stored proof without a readable date is not valid.
    expect(readSafetyCurrent('read-safety:v1:', NOW)).toBe(false);
    expect(readSafetyCurrent('read-safety:v1:2026-11-16', NOW)).toBe(true);
  });

  it('repeats the proof when the stored proof is older than the read method', async () => {
    select([A, B]);
    twoConversations();
    h.store.putRunMarker('read-safety', 'read-safety:v0:2026-12-01');
    expect(await run()).toMatchObject({ complete: true });
    expect(h.proofReads).toEqual([SELF_CHAT, A]);
    expect(h.store.checkpoint('read-safety')).toMatch(/^read-safety:v1:/);
  });
});

describe('the Teams history worker: saved messages', () => {
  it('saves the author id, marks the account’s own messages as own, and keeps the parent and time of a held message', async () => {
    select([A]);
    proven();
    const mine = {
      ...message(A, 'a-mine', 2),
      author: `https://fixture.invalid/v1/users/ME/contacts/8:orgid:${objectId}`,
    };
    // A held message whose saved placement differs from the history answer (the cache's reply-chain evidence).
    h.store.commit({
      accountKey,
      stream: 'seed',
      previous: 'seed-1',
      next: 'seed-2',
      conversations: [],
      messages: [
        {
          id: 'a-held',
          conversation: A,
          author: '8:orgid:b0b0b0b0-0000-4000-8000-00000000000b',
          body: 'Held.',
          sentAt: NOW - 3 * DAY + 5,
          revision: 1,
          parent: 'chain',
          deleted: false,
          mentions: [],
          files: [],
          reactions: [],
        },
      ],
    });
    h.script.set(A, new Map([['first', page([message(A, 'a-other', 1), mine, message(A, 'a-held', 3)])]]));
    expect(await run()).toMatchObject({ complete: true });
    const rows = h.db
      .prepare('SELECT message, direction, parent, timestamp FROM teams_messages WHERE conversation=? ORDER BY message')
      .all(A) as Array<{ message: string; direction: string; parent: string | null; timestamp: number }>;
    expect(rows).toEqual([
      { message: 'a-held', direction: 'incoming', parent: 'chain', timestamp: NOW - 3 * DAY + 5 },
      { message: 'a-mine', direction: 'outgoing', parent: null, timestamp: NOW - 2 * DAY },
      { message: 'a-other', direction: 'incoming', parent: null, timestamp: NOW - DAY },
    ]);
    const author = h.db
      .prepare("SELECT payload->>'$.message.author' FROM teams_messages WHERE message='a-other'")
      .pluck()
      .get();
    expect(author).toBe('8:orgid:b0b0b0b0-0000-4000-8000-00000000000b');
  });

  it('keeps the saved mentions, files and reactions of a held message, and its Inbox membership by mention', async () => {
    const C = '19:fixture-channel@thread.tacv2';
    h.store.commit({
      accountKey,
      stream: 'seed-channel',
      previous: null,
      next: 'seed-channel-1',
      conversations: [{ id: C, kind: 'channel', teamId: '19:fixture-team@thread.tacv2', name: 'Fixture Channel' }],
      messages: [],
    });
    select([C]);
    proven();
    const self = `8:orgid:${objectId}`;
    const saved = {
      mentions: [{ id: self, name: 'Alex Example' }],
      files: [{ id: 'file-1', name: 'plan.pdf' }],
      reactions: [{ actor: '8:orgid:b0b0b0b0-0000-4000-8000-00000000000b', emoji: 'like' }],
    };
    // The cache pass saved the post with its mention of the user, a file and a reaction.
    h.store.commit({
      accountKey,
      stream: 'seed-channel',
      previous: 'seed-channel-1',
      next: 'seed-channel-2',
      conversations: [],
      messages: [
        {
          id: 'c-held',
          conversation: C,
          author: '8:orgid:b0b0b0b0-0000-4000-8000-00000000000b',
          body: 'Held.',
          sentAt: NOW - 2 * DAY,
          revision: 1,
          parent: null,
          deleted: false,
          ...saved,
          mentionsSelf: true,
        },
      ],
    });
    const payload = (id: string) =>
      JSON.parse(
        h.db
          .prepare('SELECT payload FROM teams_messages WHERE conversation=? AND message=?')
          .pluck()
          .get(C, id) as string,
      ).message as Record<string, unknown>;
    const mentionsSelf = (id: string) =>
      h.db.prepare('SELECT mentions_self FROM teams_messages WHERE conversation=? AND message=?').pluck().get(C, id);
    expect(mentionsSelf('c-held')).toBe(1);
    // The history read returns a later revision of the post (an edit) and a post that only it knows.
    const edited = { ...message(C, 'c-held', 2), body: 'Held, edited.' };
    h.script.set(C, new Map([['first', page([message(C, 'c-new', 1), edited])]]));
    expect(await run()).toMatchObject({ complete: true });
    expect(payload('c-held')).toMatchObject({ body: 'Held, edited.', revision: edited.revision, ...saved });
    expect(payload('c-held').mentionsSelf).toBe(true);
    expect(mentionsSelf('c-held')).toBe(1);
    // No recorded history shape names mentions, files or reactions: a post that only the history read knows has none.
    expect(payload('c-new')).toMatchObject({ mentions: [], files: [], reactions: [] });
    expect(mentionsSelf('c-new')).toBe(0);
  });

  it('fills in the mentions, files and reactions of a message that only the history read saved, at the next cache pass', async () => {
    const C = '19:fixture-channel@thread.tacv2';
    const conversation = {
      id: C,
      kind: 'channel' as const,
      teamId: '19:fixture-team@thread.tacv2',
      name: 'Fixture Channel',
    };
    h.store.commit({
      accountKey,
      stream: 'seed-channel',
      previous: null,
      next: 'seed-channel-1',
      conversations: [conversation],
      messages: [],
    });
    select([C]);
    proven();
    const self = `8:orgid:${objectId}`;
    // The history read saves the post first: its answer names no mention, file or reaction.
    const post = message(C, 'c-post', 2);
    h.script.set(C, new Map([['first', page([post])]]));
    expect(await run()).toMatchObject({ complete: true });
    const row = () =>
      h.db
        .prepare(
          `SELECT m.timestamp, m.parent, m.mentions_self mentionsSelf, m.payload->'$.message' message, r.revision
           FROM teams_messages m JOIN source_records r ON r.id=m.record_id WHERE m.conversation=? AND m.message=?`,
        )
        .get(C, 'c-post') as {
        timestamp: number;
        parent: string | null;
        mentionsSelf: number;
        message: string;
        revision: number;
      };
    const first = row();
    expect(first).toMatchObject({ timestamp: post.sentAt, parent: null, mentionsSelf: 0 });
    // The cache pass of the next run has the same revision, with the mention of the user, a file and a reaction. Its
    // time is the arrival time, which differs from the compose time of the history answer.
    const saved = {
      mentions: [{ id: self, name: 'Alex Example' }],
      files: [{ id: 'file-1', name: 'plan.pdf' }],
      reactions: [{ actor: '8:orgid:b0b0b0b0-0000-4000-8000-00000000000b', emoji: 'like' }],
    };
    h.snapshot = [
      {
        conversation,
        messages: [
          {
            id: 'c-post',
            conversation: C,
            author: '8:orgid:b0b0b0b0-0000-4000-8000-00000000000b',
            body: post.body,
            sentAt: post.sentAt + 750,
            revision: post.revision,
            parent: null,
            deleted: false,
            ...saved,
            mentionsSelf: true,
          },
        ],
      },
    ];
    h.clock.now = NOW + 300_000;
    expect(await run()).toMatchObject({ complete: true });
    const filled = row();
    // The held placement stays, and the details arrive with a new record revision, so the projection runs again.
    expect(filled).toMatchObject({
      timestamp: post.sentAt,
      parent: null,
      mentionsSelf: 1,
      revision: first.revision + 1,
    });
    expect(JSON.parse(filled.message)).toMatchObject({ ...saved, mentionsSelf: true });
    // A later cache pass at the same revision changes nothing: the row is no longer one that only the history read wrote.
    h.clock.now = NOW + 600_000;
    expect(await run()).toMatchObject({ complete: true });
    expect(row().revision).toBe(filled.revision);
  });
});
