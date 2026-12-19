import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { TeamsConnector } from '../../connectors/teams/connector';
import {
  performTeamsAction,
  reconcileTeamsAttempt,
  type TeamsActionPort,
} from '../../main/sources/microsoft/teamsActions';
import { TeamsStore, type TeamsBatch } from './store';
import { deleteMicrosoftAccount } from '../microsoft/microsoftAccounts';
import { getSourceRecord, type SourceRecord } from '../source/sourceRecords';
import { teamsAccountId } from './teamsSourceAccounts';
import { teamsMessageKey } from '../../source/contract';

let db: Db;
let store: TeamsStore;
const account = '72f988bf-86f1-41af-91ab-2d7cd011db47:ada@example.org';
const batch: TeamsBatch = {
  accountKey: account,
  stream: 'channel:1',
  previous: null,
  next: 'cursor1',
  conversations: [{ id: '1', kind: 'channel', name: 'Engineering', teamId: 'a', members: [{ id: 'me', name: 'Ada' }] }],
  messages: [
    {
      id: '1',
      conversation: '1',
      author: 'me',
      body: 'hello',
      sentAt: 4,
      revision: 4,
      parent: null,
      deleted: false,
      mentions: [],
      files: [],
      reactions: [],
    },
  ],
};
beforeEach(() => {
  db = open(':memory:');
  db.prepare(
    "INSERT INTO microsoft_accounts(account_key,address,tenant_id,account_type,created_at,verified_at) VALUES(?,?,?,'work',0,0)",
  ).run(account, 'ada@example.org', account.split(':')[0]);
  store = new TeamsStore(db, account);
});
afterEach(() => db.close());

it('refreshes a verified flag at the same revision and preserves it on omission', () => {
  const message = { ...batch.messages[0]!, sentAt: Date.now(), read: false };
  store.commit({ ...batch, messages: [message] });
  store.commit({
    ...batch,
    previous: 'cursor1',
    next: 'cursor2',
    messages: [{ ...message, read: true, body: 'unverified change' }],
  });
  expect(store.history('1')[0]).toMatchObject({ read: true, body: 'hello' });
  store.commit({
    ...batch,
    previous: 'cursor2',
    next: 'cursor3',
    messages: [{ ...batch.messages[0]!, sentAt: message.sentAt, revision: 5 }],
  });
  expect(store.history('1')[0]).toMatchObject({ read: true });
});
it('isolates identical conversation IDs across tenants and rejects cross-account batches', () => {
  const other = account.replace('72f988bf', '82f988bf');
  db.prepare(
    "INSERT INTO microsoft_accounts(account_key,address,tenant_id,account_type,created_at,verified_at) VALUES(?,?,?,'work',0,0)",
  ).run(other, 'ada@example.org', other.split(':')[0]);
  const second = new TeamsStore(db, other);
  store.commit(batch);
  expect(second.history('1')).toEqual([]);
  expect(() => second.commit(batch)).toThrow('teams-wrong-account');
  expect(second.checkpoint(batch.stream)).toBeNull();
});

it('binds posts and replies to the existing team, channel, root and live revision', () => {
  const post = batch.messages[0]!;
  const reply = { ...post, id: '2', parent: '1', sentAt: 5 };
  store.commit({ ...batch, messages: [post, reply] });
  const target = { teamId: 'a', conversation: '1', root: null };
  const thread = { ...target, root: '1' };
  const edit = { ...thread, message: '2', revision: 4 };
  expect(store.channelTarget(target)).toBe(true);
  expect(store.channelTarget(thread)).toBe(true);
  expect(store.channelTarget({ ...target, message: '1', revision: 4 })).toBe(true);
  expect(store.channelTarget(edit)).toBe(true);
  for (const change of [{ root: '2' }, { teamId: 'b' }, { conversation: 'elsewhere' }, { root: null }, { revision: 3 }])
    expect(store.channelTarget({ ...edit, ...change })).toBe(false);
  expect(store.channelTarget({ ...thread, root: '2' })).toBe(false);
  expect(new TeamsStore(db, 'other').channelTarget(thread)).toBe(false);
  store.commit({
    ...batch,
    previous: 'cursor1',
    next: 'cursor2',
    messages: [{ ...reply, body: 'edited', revision: 5 }],
  });
  expect(store.history('1', undefined, '1')[0]?.body).toBe('edited');
  expect(store.channelTarget(edit)).toBe(false);
  store.commit({
    ...batch,
    previous: 'cursor2',
    next: 'cursor3',
    messages: [
      { ...post, deleted: true, revision: 6 },
      { ...reply, deleted: true, revision: 6 },
    ],
  });
  expect(store.history('1')).toEqual([]);
  expect(store.channelTarget(thread)).toBe(false);
  expect(store.channelTarget({ ...edit, revision: 6 })).toBe(false);
  expect(store.channelTarget(target)).toBe(true);
  store.commit({ ...batch, previous: 'cursor3', next: 'cursor4', messages: [], accessLost: ['1'] });
  expect(store.channelTarget(target)).toBe(false);
});
it('keeps channel history separate from chat-only permissions', () => {
  store.commit({ ...batch, conversations: [...batch.conversations, { id: 'c', kind: 'meeting', name: 'Meeting' }] });
  expect(store.history('1')).toHaveLength(1);
  expect(store.writableChat('1')).toBeNull();
  expect(store.writableChat('missing')).toBeNull();
  expect(store.writableChat('c')).toBe('meeting');
  expect(new TeamsStore(db, 'other').writableChat('c')).toBeNull();
  store.commit({ ...batch, previous: 'cursor1', next: 'cursor2', accessLost: ['c'] });
  expect(store.writableChat('c')).toBeNull();
});
it('keeps a stable cursor across 26 equal timestamps', () => {
  store.commit({
    ...batch,
    messages: Array.from({ length: 26 }, (_, index) => ({ ...batch.messages[0]!, id: String(index) })),
  });
  const first = store.history('1');
  const rest = store.history('1', first.at(-1));
  expect(first).toHaveLength(25);
  expect(rest).toHaveLength(1);
  expect(new Set([...first, ...rest].map((m) => m.id)).size).toBe(26);
});

it('retains an older root when a new reply arrives after a restart', async () => {
  const stream = batch.stream;
  const identity = async () => ({
    tenant: account.split(':')[0]!,
    address: 'ada@example.org',
    guest: false,
    url: 'https://teams.cloud.microsoft/',
  });
  for (const mode of ['backfill', 'watch'] as const) {
    const reader = new TeamsConnector(account, {
      identity,
      current: () => true,
      streams: async () => [stream],
      checkpoint: (s) => store.checkpoint(s),
      page: async (_, previous) => ({
        batch:
          previous === null
            ? batch
            : {
                ...batch,
                previous,
                next: 'cursor2',
                conversations: [],
                messages: [{ ...batch.messages[0]!, id: '2', parent: '1', sentAt: 8, revision: 8 }],
              },
        more: false,
        unsupported: 0,
      }),
    });
    for await (const page of reader[mode]()) store.commit(page);
    store = new TeamsStore(db, account);
  }
  expect(store.history('1', undefined, '1').map((m) => m.id)).toEqual(['2', '1']);
});

it('commits a bounded page with its checkpoint and ignores older revisions after deletion', () => {
  store.commit(batch);
  expect(store.history('1')).toMatchObject([{ body: 'hello' }]);
  expect(store.checkpoint(batch.stream)).toBe('cursor1');
  expect(() => store.commit(batch)).toThrow();
  store.commit({
    ...batch,
    previous: 'cursor1',
    next: 'cursor2',
    messages: [{ ...batch.messages[0]!, revision: 6, deleted: true }],
  });
  store.commit({ ...batch, previous: 'cursor2', next: 'cursor3' });
  expect(store.history('1')).toEqual([]);
  expect(JSON.stringify(db.prepare('SELECT * FROM teams_messages').all())).not.toContain('hello');
});
it('rolls back malformed pages and preserves history on access loss', () => {
  expect(() =>
    store.commit({ ...batch, messages: [...batch.messages, { ...batch.messages[0]!, conversation: 'missing' }] }),
  ).toThrow();
  expect(store.checkpoint(batch.stream)).toBeNull();
  expect(store.history('1')).toEqual([]);
  store.commit(batch);
  store.commit({ ...batch, previous: 'cursor1', next: 'cursor2', messages: [], conversations: [], accessLost: ['1'] });
  expect(store.history('1')).toEqual([]);
  expect(db.prepare('SELECT count(*) AS n FROM teams_messages').get()).toEqual({ n: 1 });
  store.commit({ ...batch, stream: 'older-thread' });
  expect(store.history('1')).toEqual([]);
});
it('restores saved history only when a later verified page reacquires the conversation', () => {
  store.commit(batch);
  store.commit({ ...batch, previous: 'cursor1', next: 'cursor2', conversations: [], messages: [], accessLost: ['1'] });
  expect(store.history('1')).toEqual([]);
  store.commit({ ...batch, previous: 'cursor2', next: 'cursor3', conversations: [], messages: [] });
  expect(store.history('1')).toEqual([]);
  store.commit({ ...batch, previous: 'cursor3', next: 'cursor4', messages: [], accessRestored: ['1'] });
  expect(store.history('1')).toMatchObject([{ id: '1', body: 'hello' }]);
});
it('rejects edits that move an existing message to a different root or timestamp', () => {
  store.commit(batch);
  for (const change of [{ parent: 'other' }, { sentAt: 999 }]) {
    expect(() =>
      store.commit({
        ...batch,
        previous: 'cursor1',
        next: 'cursor2',
        messages: [{ ...batch.messages[0]!, revision: 9, ...change }],
      }),
    ).toThrow();
  }
  expect(store.checkpoint(batch.stream)).toBe('cursor1');
});
it('keeps uncertain attempts across restart and blocks a second dispatch', () => {
  store.begin('attempt1', 'send', 'digest', 1);
  const restarted = new TeamsStore(db, account);
  expect(restarted.pending()).toMatchObject([{ id: 'attempt1', operation: 'send' }]);
  expect(() => restarted.begin('attempt2', 'send', 'digest', 2)).toThrow();
  restarted.settle('attempt1', 'confirmed', 3);
  expect(restarted.pending()).toEqual([]);
  expect(() => restarted.begin('attempt1', 'send', 'digest', 4)).toThrow();
  restarted.begin('attempt2', 'send', 'digest', 4);
  deleteMicrosoftAccount(db, account);
  expect(store.pending()).toEqual([]);
});
it('keeps a redacted proof for read-only reconciliation after restart', () => {
  const proof = JSON.stringify({ version: 1, kind: 'edit', conversation: 'c', bodyHash: 'abc' });
  store.begin('attempt', 'edit', 'digest', 1, proof);
  const restarted = new TeamsStore(db, account);
  expect(restarted.pending()).toMatchObject([{ id: 'attempt', operation: 'edit', digest: 'digest', proof }]);
});
it('reconciles a persisted channel edit after restart without dispatching again', async () => {
  store.commit(batch);
  const identity = async () => ({
    tenant: account.split(':')[0]!,
    address: 'ada@example.org',
    guest: false,
    url: 'https://teams.cloud.microsoft/',
  });
  const port: TeamsActionPort = {
    accountKey: account,
    current: () => true,
    identity,
    journal: store,
    now: () => 10,
    inspect: async () => ({
      kind: 'channel',
      teamId: 'a',
      allowed: true,
      conversation: '1',
      root: null,
      message: '1',
      revision: 4,
      own: true,
      recipients: [],
      body: 'revised',
      mentions: [],
      files: [],
    }),
    dispatch: async () => {
      throw new Error('timeout');
    },
  };
  const request = {
    kind: 'edit' as const,
    teamId: 'a',
    conversation: '1',
    root: null,
    message: '1',
    revision: 4,
    body: 'revised',
  };
  expect(await performTeamsAction(port, 'attempt', request)).toBe('uncertain');
  const restarted = new TeamsStore(db, account);
  expect(restarted.pending()).toHaveLength(1);
  expect(restarted.pending()[0]?.proof).not.toContain('revised');
  expect(
    await reconcileTeamsAttempt({ ...port, journal: restarted }, 'attempt', async () => [
      {
        kind: 'channel',
        effect: 'edit',
        accountKey: account,
        teamId: 'a',
        allowed: true,
        conversation: '1',
        root: null,
        message: '1',
        revision: 5,
        own: true,
        recipients: [],
        body: 'revised',
        mentions: [],
        files: [],
      },
    ]),
  ).toBe('confirmed');
  expect(restarted.pending()).toEqual([]);
});

// unify-teams-shared-surfaces task 3.1: the store writes source records through the Teams repository.
const recordOf = (conversation: string, message: string): SourceRecord | undefined =>
  db
    .prepare(
      `SELECT r.* FROM source_records r JOIN teams_messages m ON m.record_id=r.id
       WHERE m.account_id=? AND m.conversation=? AND m.message=?`,
    )
    .get(teamsAccountId(db, account), conversation, message) as SourceRecord | undefined;

it('writes a source record and its normalized row for a new message', () => {
  store.commit(batch);
  const record = recordOf('1', '1');
  expect(record).toMatchObject({
    kind: 'teams',
    state: 'live',
    revision: 1,
    account_id: teamsAccountId(db, account),
    native_key: teamsMessageKey('1', '1'),
  });
  expect(record!.payload_hash).not.toBe('');
  expect(
    db
      .prepare(
        'SELECT timestamp,revision,direction,mentions_self,context,normalized_body,normalized_status FROM teams_messages WHERE record_id=?',
      )
      .get(record!.id),
  ).toEqual({
    timestamp: 4,
    revision: 4,
    direction: 'incoming',
    mentions_self: 0,
    context: 'work',
    normalized_body: 'hello',
    normalized_status: 'ok',
  });
  expect(db.prepare('SELECT count(*) FROM teams_citations WHERE record_id=?').pluck().get(record!.id)).toBe(1);
});

it('keeps one record across a new revision, with its star and read choice', () => {
  store.commit(batch);
  const first = recordOf('1', '1')!;
  db.prepare(
    "INSERT INTO message_stars(record_id,account_id,source,starred,revision,sync,updated_at) VALUES(?,?,'teams',1,1,'local',1)",
  ).run(first.id, first.account_id);
  db.prepare('INSERT INTO record_read_state(record_id,read,updated_at) VALUES(?,1,1)').run(first.id);
  store.commit({
    ...batch,
    previous: 'cursor1',
    next: 'cursor2',
    messages: [{ ...batch.messages[0]!, body: 'hello again', revision: 5 }],
  });
  const second = recordOf('1', '1')!;
  expect(second.id).toBe(first.id);
  expect(second.revision).toBe(2);
  expect(second.payload_hash).not.toBe(first.payload_hash);
  expect(store.history('1')[0]?.body).toBe('hello again');
  expect(db.prepare('SELECT 1 FROM message_stars WHERE record_id=?').get(first.id)).toBeTruthy();
  expect(db.prepare('SELECT read FROM record_read_state WHERE record_id=?').pluck().get(first.id)).toBe(1);
  // The same delivery again changes nothing.
  store.commit({
    ...batch,
    previous: 'cursor2',
    next: 'cursor3',
    messages: [{ ...batch.messages[0]!, body: 'hello again', revision: 5 }],
  });
  expect(recordOf('1', '1')!.revision).toBe(2);
});

it('marks a tombstone deleted, keeps the thread link and revives the same record later', () => {
  const post = batch.messages[0]!;
  const reply = { ...post, id: '2', parent: '1', sentAt: 5 };
  store.commit({ ...batch, messages: [post, reply] });
  const root = recordOf('1', '1')!;
  store.commit({ ...batch, previous: 'cursor1', next: 'cursor2', messages: [{ ...post, deleted: true, revision: 6 }] });
  expect(getSourceRecord(db, root.id)).toMatchObject({ state: 'deleted', revision: 2 });
  expect(
    db.prepare('SELECT parent,payload,revision FROM teams_messages WHERE record_id=?').get(recordOf('1', '2')!.id),
  ).toMatchObject({ parent: '1', revision: 4 });
  expect(db.prepare('SELECT payload FROM teams_messages WHERE record_id=?').pluck().get(root.id)).toBeNull();
  expect(db.prepare('SELECT count(*) FROM teams_citations WHERE record_id=?').pluck().get(root.id)).toBe(0);
  // A tombstone for a message Brief never held keeps its place in the thread as a deleted record.
  store.commit({
    ...batch,
    previous: 'cursor2',
    next: 'cursor3',
    messages: [{ ...post, id: '3', parent: '1', deleted: true, revision: 7 }],
  });
  expect(recordOf('1', '3')).toMatchObject({ state: 'deleted' });
  store.commit({
    ...batch,
    previous: 'cursor3',
    next: 'cursor4',
    messages: [{ ...post, body: 'back', revision: 8 }],
  });
  expect(recordOf('1', '1')).toMatchObject({ id: root.id, state: 'live', revision: 3 });
  expect(store.history('1', undefined, '1').map((m) => m.body)).toContain('back');
});

it('keeps safety, history and read progress separate and creates no account for them', () => {
  expect(store.putRunMarker('read-safety', 'read-safety:v1:2026-12-15T00:00:00.000Z')).toBe(false);
  expect(teamsAccountId(db, account)).toBeUndefined();
  store.commit(batch);
  expect(store.putRunMarker('read-safety', 'read-safety:v1:2026-12-15T00:00:00.000Z')).toBe(true);
  expect(store.putRunMarker('history-pass', '{"v":1}')).toBe(true);
  expect(store.putRunMarker('history-pass', '{"v":1,"attempts":2}')).toBe(true);
  expect(store.putRunMarker('read-pass', 'read-key')).toBe(true);
  expect(store.checkpoint('read-pass')).toBe('read-key');
  expect(store.checkpoint('read-safety')).toBe('read-safety:v1:2026-12-15T00:00:00.000Z');
  expect(store.checkpoint('history-pass')).toBe('{"v":1,"attempts":2}');
  for (const stream of ['channel:1', 'teams-cache', 'history:1', 'catalog'])
    expect(() => store.putRunMarker(stream as 'read-safety', 'x')).toThrow('teams-run-marker');
  expect(store.checkpoint('channel:1')).toBe('cursor1');
});

it('lists the saved conversations of a selection, most recently active first, and the placement of held messages', () => {
  store.commit({
    ...batch,
    conversations: [
      ...batch.conversations,
      { id: '2', kind: 'direct', name: 'Grace' },
      { id: '3', kind: 'group', name: 'Quiet' },
    ],
    messages: [
      ...batch.messages,
      { ...batch.messages[0]!, id: '20', conversation: '2', sentAt: 9, revision: 9, parent: null },
      { ...batch.messages[0]!, id: '21', conversation: '2', sentAt: 7, revision: 7, parent: '20' },
    ],
  });
  expect(store.historyConversations(['1', '2', '3', 'missing'])).toEqual([
    { id: '2', kind: 'direct', last: 9, accessible: true },
    { id: '1', kind: 'channel', last: 4, accessible: true },
    { id: '3', kind: 'group', last: null, accessible: true },
  ]);
  store.commit({ ...batch, previous: 'cursor1', next: 'cursor1b', conversations: [], messages: [], accessLost: ['3'] });
  expect(store.historyConversations(['3'])).toEqual([{ id: '3', kind: 'group', last: null, accessible: false }]);
  expect(store.historyConversations([])).toEqual([]);
  expect(new TeamsStore(db, account.replace('ada', 'eve')).historyConversations(['1'])).toEqual([]);
  expect(store.heldPlacement('2', ['20', '21', 'missing'])).toEqual(
    new Map([
      ['20', { parent: null, sentAt: 9 }],
      ['21', { parent: '20', sentAt: 7 }],
    ]),
  );
  expect(store.heldPlacement('2', [])).toEqual(new Map());
});

it('gives the saved mentions, files and reactions of held messages, and none for a deleted message', () => {
  const marked = {
    mentions: [{ id: 'me', name: 'Ada' }],
    files: [{ id: 'f1', name: 'plan.pdf' }],
    reactions: [{ actor: 'grace', emoji: 'like' }],
  };
  store.commit({
    ...batch,
    messages: [
      { ...batch.messages[0]!, ...marked, mentionsSelf: true },
      { ...batch.messages[0]!, id: '2', sentAt: 5, revision: 5 },
      { ...batch.messages[0]!, id: '3', sentAt: 6, revision: 6, deleted: true, body: '' },
    ],
  });
  expect(store.heldDetails('1', ['1', '2', '3', 'missing'])).toEqual(
    new Map([
      ['1', { ...marked, mentionsSelf: true }],
      ['2', { mentions: [], files: [], reactions: [] }],
    ]),
  );
  expect(store.heldDetails('1', [])).toEqual(new Map());
  expect(new TeamsStore(db, account.replace('ada', 'eve')).heldDetails('1', ['1'])).toEqual(new Map());
});

// Value: protects=equal revision; fails_when=verified emoji stays lost; why_new=correction; seam=real repository
it('repairs a proven conversion once without allowing equal revision edits', () => {
  store.commit(batch);
  const change = (previous: string, next: string, body: string, legacyBody: string) =>
    store.commit({ ...batch, previous, next, messages: [{ ...batch.messages[0]!, body, legacyBody }] });
  change('cursor1', '2', 'hello😀', 'hello');
  change('2', '3', 'hello😀', 'hello');
  change('3', '4', 'conflict', 'other');
  expect(store.history('1')[0]?.body).toBe('hello😀');
});

// Value: protects=first observation; fails_when=unknown media becomes false empty; why_new=missing text; seam=store
it('defers an unknown image without a file until a verified observation arrives', () => {
  store.commit({ ...batch, messages: [{ ...batch.messages[0]!, body: '', uncertainBody: true, files: [] }] });
  expect(recordOf('1', '1')).toBeUndefined();
  store.commit({ ...batch, previous: 'cursor1', next: 'cursor2' });
  expect(store.history('1')[0]?.body).toBe('hello');
});

// Value: protects=mixed media; fails_when=an unrelated image hides a known emoji; why_new=real cache; seam=store
it('accepts only proven equal-revision emoji additions beside unknown media', () => {
  store.commit(batch);
  const observe = (previous: string, next: string, revision: number, body: string, legacyBody: string) =>
    store.commit({
      ...batch,
      previous,
      next,
      messages: [{ ...batch.messages[0]!, body, revision, legacyBody, uncertainBody: true }],
    });
  const rev = batch.messages[0]!.revision;
  observe('cursor1', '2', rev, 'hello😀', 'hello');
  observe('2', '3', rev + 1, 'short', 'hello😀');
  expect(store.history('1')[0]?.body).toBe('hello😀');
  expect(recordOf('1', '1')?.revision).toBe(2);
});
