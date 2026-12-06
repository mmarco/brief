import { slacrawlFixtureOptions } from '../../../tests/fixtures/helper-spawn';
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { SlacrawlClient, type SlackReactionRequest } from './slacrawl-client';
import { SlackStoreReader } from './store-reader';
import { FIXTURE_SESSION, fakeSlacrawl } from './test-fixtures';
import { FIXTURE_CONVERSATIONS as C, FIXTURE_TEAMS } from './fixture-core.mjs';
import type { SlackSendExecution } from '../../shared/web/slackSend';

const STUB = resolve('seeds/slacrawl-fixture/slacrawl-stub.sh');
const PACE = { history: 40, files: 20, search: 10, meta: 30 };
const roots: string[] = [];
const attempt = (overrides: Partial<SlackSendExecution> = {}): SlackSendExecution => ({
  id: '11111111-1111-4111-8111-111111111111',
  accountId: 'fixture-account',
  generation: 1,
  teamId: FIXTURE_TEAMS.default.team,
  selfId: FIXTURE_TEAMS.default.self,
  draftId: 'draft',
  draftRevision: 1,
  predecessorId: null,
  nativeConversationId: C.dm,
  parentId: null,
  body: 'Hello',
  composition: null,
  payload: 'Hello',
  payloadDigest: createHash('sha256').update('Hello').digest('hex'),
  clientMessageId: '22222222-2222-4222-8222-222222222222',
  state: 'dispatching',
  error: null,
  retryAfter: null,
  receipt: null,
  published: false,
  createdAt: Date.now(),
  updatedAt: Date.now(),
  authorizationId: '33333333-3333-4333-8333-333333333333',
  dispatchedAt: Date.now(),
  ...overrides,
});

function makeClient(mode: 'stub' | 'fake', env: Record<string, string> = {}): SlacrawlClient {
  const root = mkdtempSync(join(tmpdir(), 'brief-send-fixture-'));
  roots.push(root);
  const storeDir = join(root, 'store');
  mkdirSync(storeDir);
  return new SlacrawlClient({
    ...slacrawlFixtureOptions,
    binaryPath: mode === 'stub' ? STUB : '/fake/slacrawl',
    storeDir,
    session: FIXTURE_SESSION,
    fixtureEnv: { SLACRAWL_STUB_NOW: String(Date.now()), ...env },
    ...(mode === 'fake' ? { spawnFn: fakeSlacrawl().spawnFn } : {}),
    stallMs: 3_000,
  });
}

async function ready(client: SlacrawlClient): Promise<void> {
  await client.boot(PACE);
  const walk = join(client.storeDir, 'walk.json');
  writeFileSync(walk, JSON.stringify([{ id: C.dm, since: '' }]));
  await client.sync(walk, PACE);
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe.each(['stub', 'fake'] as const)('%s Slack send fixture', (mode) => {
  it('records an exact raw receipt and replays one authorized post', async () => {
    const client = makeClient(mode);
    await ready(client);
    const input = attempt();
    const first = await client.sendText(input);
    expect(first.state).toBe('acknowledged');
    expect(await client.sendText(input)).toEqual(first);
    expect(
      await client.sendStatus({
        teamId: input.teamId,
        selfId: input.selfId,
        conversationId: input.nativeConversationId,
        threadTs: null,
        clientMessageId: input.clientMessageId,
        ts: null,
        dispatchedAt: input.dispatchedAt,
      }),
    ).toEqual({ state: 'confirmed', receipt: first.state === 'acknowledged' ? first.receipt : undefined });
    const reader = SlackStoreReader.open(client.storeDir);
    try {
      const held = reader.sendReceipt(input.clientMessageId);
      expect(held?.receipt).toEqual(first.state === 'acknowledged' ? first.receipt : undefined);
      expect(held?.rawMessage).toMatchObject({ text: input.payload, client_msg_id: input.clientMessageId });
      expect(reader.sendReceipts('', 50)).toHaveLength(1);
    } finally {
      reader.close();
    }
    const state = JSON.parse(readFileSync(join(client.storeDir, '.fixture-state.json'), 'utf8'));
    expect(state.posts).toBe(1);
  });

  it('keeps emoji codes and characters in the Slack payload', async () => {
    const client = makeClient(mode);
    await ready(client);
    const text = 'Done :shipit: 🎉';
    const input = attempt({
      body: text,
      payload: text,
      payloadDigest: createHash('sha256').update(text).digest('hex'),
      clientMessageId: '66666666-6666-4666-8666-666666666666',
    });
    expect((await client.sendText(input)).state).toBe('acknowledged');
    const reader = SlackStoreReader.open(client.storeDir);
    try {
      const raw = reader.sendReceipt(input.clientMessageId)?.rawMessage as { text?: unknown } | undefined;
      expect(raw?.text).toBe('Done :shipit: 🎉');
    } finally {
      reader.close();
    }
  });

  it('recovers a lost acknowledgement without reposting', async () => {
    const client = makeClient(mode, { SLACRAWL_STUB_SEND_STOP: 'after-acceptance' });
    await ready(client);
    const input = attempt();
    await expect(client.sendText(input)).rejects.toBeDefined();
    const result = await client.sendStatus({
      teamId: input.teamId,
      selfId: input.selfId,
      conversationId: input.nativeConversationId,
      threadTs: null,
      clientMessageId: input.clientMessageId,
      ts: null,
      dispatchedAt: input.dispatchedAt,
    });
    expect(result.state).toBe('confirmed');
    expect((await client.sendText(input)).state).toBe('acknowledged');
    const state = JSON.parse(readFileSync(join(client.storeDir, '.fixture-state.json'), 'utf8'));
    expect(state.posts).toBe(1);
  });

  it('refuses a retry that changes text while reusing its digest', async () => {
    const client = makeClient(mode, { SLACRAWL_STUB_SEND_RESULT: 'rejected' });
    await ready(client);
    const input = attempt();
    expect((await client.sendText(input)).state).toBe('rejected');
    const changed = attempt({ payload: 'Different', authorizationId: '44444444-4444-4444-8444-444444444444' });
    await client.sendText(changed).catch(() => undefined);
    const state = JSON.parse(readFileSync(join(client.storeDir, '.fixture-state.json'), 'utf8'));
    expect(state.posts).toBe(1);
  });

  it('keeps out-of-window and invalid native evidence inconclusive', async () => {
    const client = makeClient(mode, { SLACRAWL_STUB_SEND_STOP: 'after-acceptance' });
    await ready(client);
    const input = attempt();
    await expect(client.sendText(input)).rejects.toBeDefined();
    const db = new Database(client.dbPath);
    try {
      for (const ts of ['1.000001', 'not-a-ts']) {
        db.prepare('UPDATE brief_send_ledger SET raw_message=? WHERE client_message_id=?').run(
          JSON.stringify({ user: input.selfId, ts, client_msg_id: input.clientMessageId }),
          input.clientMessageId,
        );
        const result = await client.sendStatus({
          teamId: input.teamId,
          selfId: input.selfId,
          conversationId: input.nativeConversationId,
          threadTs: null,
          clientMessageId: input.clientMessageId,
          ts: null,
          dispatchedAt: input.dispatchedAt,
        });
        expect(result.state).toBe('not-found');
      }
    } finally {
      db.close();
    }
  });

  it('sends to a held channel that was never selected for history import', async () => {
    const client = makeClient(mode);
    await client.boot(PACE);
    const input = attempt({
      nativeConversationId: C.announcements,
      clientMessageId: '55555555-5555-4555-8555-555555555555',
    });
    expect((await client.sendText(input)).state).toBe('acknowledged');
  });
});

// add-emoji-reactions-and-picker D3: the fixture's `react` and `reaction-status` (brief-v0.2.9, extension 7). The
// fixture holds Slack's own reactions apart from the store's mirror row, so a lost answer or a stale mirror shows.
describe.each(['stub', 'fake'] as const)('%s Slack reaction fixture', (mode) => {
  const SELF = FIXTURE_TEAMS.default.self;
  /** The DM's first message (Anna's question), with no reaction in the corpus. */
  function target(client: SlacrawlClient): { ts: string; reactions: () => unknown } {
    const reader = SlackStoreReader.open(client.storeDir);
    let ts: string;
    try {
      ts = reader.messagesAfter(C.dm, '', null, SELF, 1)[0]!.ts;
    } finally {
      reader.close();
    }
    return {
      ts,
      reactions: () => {
        const r = SlackStoreReader.open(client.storeDir);
        try {
          const raw = r.chatMentionMessage(C.dm, ts, SELF)?.reactions;
          return raw ? JSON.parse(raw) : null;
        } finally {
          r.close();
        }
      },
    };
  }
  const request = (ts: string, extra: Partial<SlackReactionRequest> = {}): SlackReactionRequest => ({
    teamId: FIXTURE_TEAMS.default.team,
    selfId: SELF,
    conversationId: C.dm,
    messageTs: ts,
    name: '+1',
    action: 'add',
    requestId: '66666666-6666-4666-8666-666666666666',
    authorizationId: '77777777-7777-4777-8777-777777777777',
    ...extra,
  });
  const counts = (client: SlacrawlClient) => {
    const state = JSON.parse(readFileSync(join(client.storeDir, '.fixture-state.json'), 'utf8'));
    return { reacts: state.reacts ?? 0, reads: state.reactionReads ?? 0 };
  };

  it('adds and removes the own reaction, reads it back, and treats a repeat as confirmed', async () => {
    const client = makeClient(mode);
    await ready(client);
    const m = target(client);
    const events: unknown[] = [];
    expect(await client.react(request(m.ts), { onEvent: (e) => events.push(e) })).toEqual({
      state: 'confirmed',
      mirror: 'fresh',
    });
    expect(events[0]).toMatchObject({ event: 'start', command: 'react', ext_version: 7 });
    expect(m.reactions()).toEqual([{ name: '+1', users: [SELF], count: 1 }]);
    // already_reacted on add is confirmed, and the count does not change.
    expect(await client.react(request(m.ts))).toEqual({ state: 'confirmed', mirror: 'fresh' });
    expect(m.reactions()).toEqual([{ name: '+1', users: [SELF], count: 1 }]);
    expect(await client.react(request(m.ts, { action: 'remove' }))).toEqual({ state: 'confirmed', mirror: 'fresh' });
    expect(m.reactions()).toBeNull();
    // no_reaction on remove is confirmed.
    expect(await client.react(request(m.ts, { action: 'remove' }))).toEqual({ state: 'confirmed', mirror: 'fresh' });
    expect(counts(client)).toEqual({ reacts: 4, reads: 0 });
  });

  it('keeps the reaction through a later walk, as Slack holds it', async () => {
    const client = makeClient(mode);
    await ready(client);
    const m = target(client);
    await client.react(request(m.ts, { name: 'chef-kiss' }));
    const walk = join(client.storeDir, 'walk.json');
    writeFileSync(walk, JSON.stringify([{ id: C.dm, since: '' }]));
    await client.sync(walk, PACE);
    expect(m.reactions()).toEqual([{ name: 'chef-kiss', users: [SELF], count: 1 }]);
  });

  it.each(['too_many_reactions', 'invalid_name', 'is_archived', 'not_in_channel', 'message_not_found'])(
    'refuses with SLACRAWL_STUB_REACT=%s and changes nothing',
    async (code) => {
      const client = makeClient(mode, { SLACRAWL_STUB_REACT: code });
      await ready(client);
      const m = target(client);
      expect(await client.react(request(m.ts))).toEqual({ state: 'rejected', code });
      expect(m.reactions()).toBeNull();
      expect(counts(client).reacts).toBe(0);
    },
  );

  it('rate-limits with SLACRAWL_STUB_REACT=ratelimited and a retry in seconds', async () => {
    const client = makeClient(mode, { SLACRAWL_STUB_REACT: 'ratelimited' });
    await ready(client);
    expect(await client.react(request(target(client).ts))).toEqual({
      state: 'rejected',
      code: 'ratelimited',
      retryAfter: 30,
    });
  });

  it('loses the answer after the write with SLACRAWL_STUB_REACT=lost; reaction-status reads it back', async () => {
    const client = makeClient(mode, { SLACRAWL_STUB_REACT: 'lost' });
    await ready(client);
    const m = target(client);
    expect(await client.react(request(m.ts))).toEqual({ state: 'uncertain' });
    expect(m.reactions()).toBeNull();
    expect(await client.reactionStatus(request(m.ts))).toEqual({ state: 'read', mirror: 'fresh' });
    expect(m.reactions()).toEqual([{ name: '+1', users: [SELF], count: 1 }]);
    expect(counts(client)).toEqual({ reacts: 1, reads: 1 });
  });

  it('leaves the mirror stale with SLACRAWL_STUB_REACT=stale', async () => {
    const client = makeClient(mode, { SLACRAWL_STUB_REACT: 'stale' });
    await ready(client);
    const m = target(client);
    expect(await client.react(request(m.ts))).toEqual({ state: 'confirmed', mirror: 'stale' });
    expect(m.reactions()).toBeNull();
  });

  it('cannot read with SLACRAWL_STUB_REACTION_STATUS=unavailable, and reads a message it does not hold as absent', async () => {
    const off = makeClient(mode, { SLACRAWL_STUB_REACTION_STATUS: 'unavailable' });
    await ready(off);
    expect(await off.reactionStatus(request(target(off).ts))).toEqual({ state: 'unavailable' });
    const client = makeClient(mode);
    await ready(client);
    expect(await client.reactionStatus(request('1600000000.000100'))).toEqual({ state: 'read', mirror: 'absent' });
    expect(counts(client).reacts).toBe(0);
  });

  it('refuses a request for another workspace or user before any write', async () => {
    const client = makeClient(mode);
    await ready(client);
    const m = target(client);
    expect(await client.react(request(m.ts, { selfId: 'U9OTHER' }))).toEqual({
      state: 'rejected',
      code: 'identity-mismatch',
    });
    expect(m.reactions()).toBeNull();
  });
});
