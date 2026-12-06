/**
 * The Slack reaction worker (add-emoji-reactions-and-picker D3, D5) against the in-process fixture: one write per
 * request, the read-back of the one message through the store reader and the source mapper, ingestion as source
 * data, the journal settled, and only the read repeated after uncertainty.
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../../db';
import { activateSlack, pauseSlack } from '../../db/slack/slackAccounts';
import { acceptReactionRequest, reactionRequest, type ReactionRequestRow } from '../../db/reactions/reactionRequests';
import { fakeSlacrawl, FIXTURE_SESSION } from '../../connectors/slack/test-fixtures';
import { FIXTURE_CONVERSATIONS as C, FIXTURE_TEAMS } from '../../connectors/slack/fixture-core.mjs';
import type { SlackReactionOutcome, SlackReactionStatus } from '../../connectors/slack/slacrawl-client';
import { slackHandle } from '../../source/payloads/slack';
import { runSlackSpec, type SlackSourceSpec } from '../slackSourceDriver';
import { runSlackHelperTurn, runSlackWork } from '../slackWorkQueue';
import { runSlackReactionWorker, slackReactionReason } from './slackReactionWorker';

const NOW = Date.UTC(2026, 8, 20);
const TEAM = FIXTURE_TEAMS.default.team,
  SELF = FIXTURE_TEAMS.default.self;
const owned: Array<{ dir: string; db: Db }> = [];
afterEach(() => {
  for (const o of owned.splice(0)) {
    o.db.close();
    rmSync(o.dir, { recursive: true, force: true });
  }
});

/** A Brief profile that imported the fixture's DMs, and the DM's first message (no reaction in the corpus). */
async function setup(env: Record<string, string> = {}) {
  const db = open(':memory:');
  const dir = mkdtempSync(join(tmpdir(), 'brief-slack-react-'));
  owned.push({ dir, db });
  const a = activateSlack(db, {
    teamId: TEAM,
    userId: SELF,
    teamName: 'Fixture Co',
    teamUrl: 'https://fixture.slack.com/',
    enterpriseId: null,
    windowDays: 365,
    now: NOW,
  });
  const knobs: Record<string, string> = { SLACRAWL_STUB_NOW: String(NOW), ...env };
  const fake = fakeSlacrawl(knobs);
  const spec: SlackSourceSpec = {
    kind: 'slack',
    sourceAccount: { id: a.id, key: a.key, generation: a.generation },
    binaryPath: '/fake/slacrawl',
    storeDir: join(dir, 'store'),
    storeEpoch: a.storeEpoch,
    session: { ...FIXTURE_SESSION },
    step: 'check',
  };
  const opts = {
    signal: new AbortController().signal,
    region: 'US',
    filesRoot: join(dir, 'files'),
    now: () => NOW,
    sleep: async () => {},
  };
  await runSlackSpec(db, { ...spec, step: 'catalog' }, { ...opts, spawnFn: fake.spawnFn });
  await runSlackSpec(db, spec, { ...opts, spawnFn: fake.spawnFn });
  const message = db
    .prepare('SELECT record_id,ts FROM slack_messages WHERE account_id=? AND conversation_id=? ORDER BY ts LIMIT 1')
    .get(a.id, C.dm) as { record_id: string; ts: string };
  const accept = (emoji = '+1', action: 'add' | 'remove' = 'add'): ReactionRequestRow => {
    const result = acceptReactionRequest(db, {
      id: randomUUID(),
      source: 'slack',
      account_id: a.id,
      generation: a.generation,
      record_id: message.record_id,
      emoji,
      action,
      authorization_id: randomUUID(),
      request_digest: 'digest',
      created_at: NOW,
    });
    if (!('row' in result)) throw new Error('refused');
    return result.row;
  };
  const reactionsOf = () =>
    JSON.parse(
      (
        db.prepare('SELECT reactions_json FROM slack_messages WHERE record_id=?').get(message.record_id) as {
          reactions_json: string;
        }
      ).reactions_json,
    ) as unknown[];
  const counts = () => {
    const state = JSON.parse(readFileSync(join(spec.storeDir, '.fixture-state.json'), 'utf8'));
    return { reacts: state.reacts ?? 0, reads: state.reactionReads ?? 0 };
  };
  const run = (row: ReactionRequestRow, action: 'react' | 'status' = 'react', o: Partial<WorkerOptions> = {}) =>
    runSlackReactionWorker(db, { action, requestId: row.id }, spec, {
      signal: new AbortController().signal,
      spawnFn: fake.spawnFn,
      ...o,
    });
  return { db, a, spec, message, accept, reactionsOf, counts, run, knobs };
}
type WorkerOptions = Parameters<typeof runSlackReactionWorker>[3];
/** A fake helper client: `react` answers `outcome`, `reactionStatus` answers `status`. */
function fakeClient(outcome: SlackReactionOutcome, status: SlackReactionStatus = { state: 'unavailable' }) {
  return { react: vi.fn().mockResolvedValue(outcome), reactionStatus: vi.fn().mockResolvedValue(status) };
}

it('a confirmed add ingests the message as source data and deletes the request', async () => {
  const f = await setup();
  expect(f.reactionsOf()).toEqual([]);
  const row = f.accept();
  await expect(f.run(row)).resolves.toEqual({ outcome: 'confirmed', ingested: true });
  expect(reactionRequest(f.db, row.id)).toBeNull();
  // What the fixture reports for the message, through the source mapper.
  expect(f.reactionsOf()).toEqual([{ emoji: '+1', count: 1, self: true, users: [slackHandle(TEAM, SELF)] }]);
  expect(f.counts()).toEqual({ reacts: 1, reads: 0 });
});

it('a confirmed remove ingests the message without the reaction', async () => {
  const f = await setup();
  await f.run(f.accept());
  const remove = f.accept('+1', 'remove');
  await expect(f.run(remove)).resolves.toEqual({ outcome: 'confirmed', ingested: true });
  expect(f.reactionsOf()).toEqual([]);
  expect(reactionRequest(f.db, remove.id)).toBeNull();
});

it('settles already_reacted on add and no_reaction on remove as confirmed', async () => {
  const f = await setup();
  await f.run(f.accept());
  const again = f.accept();
  await expect(f.run(again)).resolves.toMatchObject({ outcome: 'confirmed' });
  expect(f.reactionsOf()).toEqual([{ emoji: '+1', count: 1, self: true, users: [slackHandle(TEAM, SELF)] }]);
  await f.run(f.accept('+1', 'remove'));
  const none = f.accept('+1', 'remove');
  await expect(f.run(none)).resolves.toMatchObject({ outcome: 'confirmed' });
  expect(reactionRequest(f.db, none.id)).toBeNull();
});

it.each([
  ['too_many_reactions', 'reaction-limit'],
  ['too_many_emoji', 'reaction-limit'],
  ['invalid_name', 'unknown-emoji'],
  ['message_not_found', 'target-unavailable'],
  ['channel_not_found', 'target-unavailable'],
  ['is_archived', 'archived'],
  ['not_in_channel', 'not-member'],
  ['not_reactable', 'target-unavailable'],
  ['ratelimited', 'rate-limited'],
] as const)('settles the Slack refusal %s as failed with %s', async (code, reason) => {
  const f = await setup({ SLACRAWL_STUB_REACT: code });
  const row = f.accept();
  await expect(f.run(row)).resolves.toEqual({ outcome: 'failed', reason, ingested: false });
  expect(reactionRequest(f.db, row.id)).toMatchObject({ state: 'failed', reason });
  expect(f.reactionsOf()).toEqual([]);
});

it('maps every other code: helper codes are not dispatched, except a lost session', () => {
  expect(slackReactionReason('invalid-auth')).toBe('account-unavailable');
  for (const code of ['identity-mismatch', 'offline', 'rate-paused', 'usage', 'helper-missing', 'surprise_code'])
    expect(slackReactionReason(code), code).toBe('not-dispatched');
  expect(slackReactionReason('reactions-unsupported')).toBe('reactions-unsupported');
});

it('refuses an archived or non-member conversation inside the queue too, without a helper call', async () => {
  for (const flag of ['is_archived=1', 'is_member=0']) {
    const f = await setup();
    f.db.prepare(`UPDATE slack_conversations SET ${flag} WHERE account_id=? AND conversation_id=?`).run(f.a.id, C.dm);
    const client = fakeClient({ state: 'confirmed', mirror: 'fresh' });
    const row = f.accept();
    await f.run(row, 'react', { client });
    expect(client.react).not.toHaveBeenCalled();
    expect(reactionRequest(f.db, row.id)).toMatchObject({
      state: 'failed',
      reason: flag === 'is_archived=1' ? 'archived' : 'not-member',
    });
  }
});

it('settles failed with not-dispatched when the account generation changed after the accept', async () => {
  const f = await setup();
  const row = f.accept();
  f.db.prepare('UPDATE source_connections SET generation=generation+1 WHERE account_id=?').run(f.a.id);
  const client = fakeClient({ state: 'confirmed', mirror: 'fresh' });
  await expect(f.run(row, 'react', { client })).resolves.toEqual({
    outcome: 'failed',
    reason: 'not-dispatched',
    ingested: false,
  });
  expect(client.react).not.toHaveBeenCalled();
  expect(reactionRequest(f.db, row.id)).toMatchObject({ state: 'failed', reason: 'not-dispatched' });
});

it('refuses with rate-limited while the account is paused, as a send does, and sends nothing', async () => {
  const f = await setup();
  pauseSlack(f.db, f.a.id, Date.now() + 60_000);
  const client = fakeClient({ state: 'confirmed', mirror: 'fresh' });
  const row = f.accept();
  await expect(f.run(row, 'react', { client })).resolves.toMatchObject({ outcome: 'failed', reason: 'rate-limited' });
  expect(client.react).not.toHaveBeenCalled();
});

it('a lost answer settles unconfirmed and runs reaction-status one time, which confirms from source data', async () => {
  const f = await setup({ SLACRAWL_STUB_REACT: 'lost' });
  const row = f.accept();
  await expect(f.run(row)).resolves.toEqual({ outcome: 'confirmed', ingested: true });
  expect(f.counts()).toEqual({ reacts: 1, reads: 1 });
  expect(f.reactionsOf()).toEqual([{ emoji: '+1', count: 1, self: true, users: [slackHandle(TEAM, SELF)] }]);
  expect(reactionRequest(f.db, row.id)).toBeNull();
});

it('when the read after a lost answer fails, the row stays unconfirmed and no react call follows', async () => {
  const f = await setup({ SLACRAWL_STUB_REACT: 'lost', SLACRAWL_STUB_REACTION_STATUS: 'unavailable' });
  const row = f.accept();
  await expect(f.run(row)).resolves.toEqual({ outcome: 'unconfirmed', ingested: false });
  expect(reactionRequest(f.db, row.id)).toMatchObject({ state: 'unconfirmed' });
  // A second react work for the same row is refused: only a status read may run for it.
  await f.run(row);
  expect(f.counts()).toEqual({ reacts: 1, reads: 1 });
  // The next read that works settles it.
  delete f.knobs.SLACRAWL_STUB_REACTION_STATUS;
  await expect(f.run(row, 'status')).resolves.toEqual({ outcome: 'confirmed', ingested: true });
  expect(f.counts()).toEqual({ reacts: 1, reads: 2 });
});

it('a read that shows the reaction missing settles failed with not-confirmed', async () => {
  const f = await setup();
  const row = f.accept();
  const client = fakeClient({ state: 'uncertain' }, { state: 'read', mirror: 'fresh' });
  await expect(f.run(row, 'react', { client })).resolves.toEqual({
    outcome: 'failed',
    reason: 'not-confirmed',
    ingested: true,
  });
  expect(client.react).toHaveBeenCalledTimes(1);
  expect(client.reactionStatus).toHaveBeenCalledTimes(1);
});

it('a confirmed write with a stale mirror reads once; unavailable leaves it unconfirmed', async () => {
  const f = await setup();
  const row = f.accept();
  const client = fakeClient({ state: 'confirmed', mirror: 'stale' });
  await expect(f.run(row, 'react', { client })).resolves.toEqual({ outcome: 'unconfirmed', ingested: false });
  expect(client.reactionStatus).toHaveBeenCalledTimes(1);
  const fresh = await setup({ SLACRAWL_STUB_REACT: 'stale' });
  const second = fresh.accept();
  await expect(fresh.run(second)).resolves.toEqual({ outcome: 'confirmed', ingested: true });
  expect(fresh.counts()).toEqual({ reacts: 1, reads: 1 });
});

it('a confirmed write whose message the helper store does not hold settles confirmed and ingests nothing', async () => {
  const f = await setup();
  const row = f.accept();
  const client = fakeClient({ state: 'confirmed', mirror: 'absent' });
  await expect(f.run(row, 'react', { client })).resolves.toEqual({ outcome: 'confirmed', ingested: false });
  expect(reactionRequest(f.db, row.id)).toBeNull();
  expect(client.reactionStatus).not.toHaveBeenCalled();
});

it('sends the name stored for an existing chip unchanged, as the journal holds it', async () => {
  const f = await setup();
  const client = fakeClient({ state: 'confirmed', mirror: 'absent' });
  await f.run(f.accept('+1::skin-tone-3'), 'react', { client });
  expect(client.react).toHaveBeenCalledWith(
    expect.objectContaining({
      teamId: TEAM,
      selfId: SELF,
      conversationId: C.dm,
      messageTs: f.message.ts,
      name: '+1::skin-tone-3',
      action: 'add',
    }),
    expect.anything(),
  );
});

it('runs a reaction after the acquisition that holds the account, never beside it', async () => {
  const f = await setup();
  const row = f.accept();
  const client = fakeClient({ state: 'confirmed', mirror: 'absent' });
  let release!: () => void;
  const acquiring = runSlackWork(
    f.a.id,
    'acquire',
    new AbortController().signal,
    () => new Promise<void>((resolve) => (release = resolve)),
  );
  const reacting = f.run(row, 'react', { client });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(client.react).not.toHaveBeenCalled();
  expect(reactionRequest(f.db, row.id)).toMatchObject({ state: 'accepted' });
  release();
  await acquiring;
  await reacting;
  expect(client.react).toHaveBeenCalledTimes(1);
});

it('a status work never writes, and a react work runs only for an accepted row', async () => {
  const f = await setup();
  const row = f.accept();
  f.db.prepare("UPDATE message_reaction_requests SET state='dispatching' WHERE id=?").run(row.id);
  const client = fakeClient({ state: 'confirmed', mirror: 'fresh' }, { state: 'unavailable' });
  await expect(f.run(row, 'react', { client })).resolves.toEqual({ outcome: 'unchanged', ingested: false });
  await expect(f.run(row, 'status', { client })).resolves.toEqual({ outcome: 'unconfirmed', ingested: false });
  expect(client.react).not.toHaveBeenCalled();
  expect(client.reactionStatus).toHaveBeenCalledTimes(1);
  expect(reactionRequest(f.db, row.id)).toMatchObject({ state: 'unconfirmed' });
});

it('a work cut while it waits for the helper turn was never sent: failed with not-dispatched', async () => {
  const f = await setup();
  const row = f.accept();
  const client = fakeClient({ state: 'confirmed', mirror: 'fresh' });
  let release!: () => void;
  const holding = runSlackHelperTurn(
    f.a.id,
    new AbortController().signal,
    () => new Promise<void>((resolve) => (release = resolve)),
  );
  const abort = new AbortController();
  const reacting = f.run(row, 'react', { client, signal: abort.signal });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(reactionRequest(f.db, row.id)).toMatchObject({ state: 'dispatching' });
  abort.abort();
  await expect(reacting).resolves.toEqual({ outcome: 'failed', reason: 'not-dispatched', ingested: false });
  expect(client.react).not.toHaveBeenCalled();
  release();
  await holding;
});

// Value: protects=a reaction shows as confirmed only when Brief stored the source's data for it; fails_when=a fresh
// mirror that Brief cannot read back (no store row, a changed key) settles confirmed with nothing ingested;
// why_new=group 5 review Minor 1; seam=client
describe('a read-back that Brief cannot store', () => {
  /** Remove the message's row from the helper store, as if the mirror had lost it after the helper's answer. */
  const dropStoreRow = (f: Awaited<ReturnType<typeof setup>>) => {
    const store = new Database(join(f.spec.storeDir, 'slacrawl.db'));
    try {
      store.prepare('DELETE FROM messages WHERE channel_id=? AND ts=?').run(C.dm, f.message.ts);
    } finally {
      store.close();
    }
  };

  it('leaves the request unconfirmed when the fresh mirror has no row Brief can read', async () => {
    const f = await setup();
    dropStoreRow(f);
    const row = f.accept();
    const client = fakeClient({ state: 'confirmed', mirror: 'fresh' });
    await expect(f.run(row, 'react', { client })).resolves.toEqual({ outcome: 'unconfirmed', ingested: false });
    expect(reactionRequest(f.db, row.id)).toMatchObject({ state: 'unconfirmed' });
  });

  it('leaves the request unconfirmed when a read after a stale mirror cannot be stored', async () => {
    const f = await setup();
    dropStoreRow(f);
    const row = f.accept();
    const client = fakeClient({ state: 'confirmed', mirror: 'stale' }, { state: 'read', mirror: 'fresh' });
    await expect(f.run(row, 'react', { client })).resolves.toEqual({ outcome: 'unconfirmed', ingested: false });
    expect(reactionRequest(f.db, row.id)).toMatchObject({ state: 'unconfirmed' });
  });

  it('deletes the request when Brief no longer holds the record: nothing is left to show it on', async () => {
    const f = await setup();
    const row = f.accept();
    const client = fakeClient({ state: 'confirmed', mirror: 'fresh' });
    client.react.mockImplementation(async () => {
      f.db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(f.message.record_id);
      return { state: 'confirmed', mirror: 'fresh' };
    });
    await expect(f.run(row, 'react', { client })).resolves.toEqual({ outcome: 'confirmed', ingested: false });
    expect(reactionRequest(f.db, row.id)).toBeNull();
  });
});
