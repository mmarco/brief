/**
 * The Slack reaction worker (add-emoji-reactions-and-picker D3, D5): one write per request, the read-back of the one
 * message from the worker's held workspace through the source mapper, ingestion as source data, the journal settled,
 * and only the read repeated after uncertainty. The writer is a fake of the page's write client that changes the held
 * message as Slack does.
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../../db';
import { activateSlack, pauseSlack } from '../../db/slack/slackAccounts';
import { acceptReactionRequest, reactionRequest, type ReactionRequestRow } from '../../db/reactions/reactionRequests';
import { heldSlackWorkspace } from '../../connectors/slack/browser/workspaceSource';
import { createFakeWorkspaceSource, fakeSlackUser } from '../../connectors/slack/testing/fakeWorkspaceSource';
import type {
  SlackReactionOutcome,
  SlackReactionRequest,
  SlackReactionStatus,
} from '../../connectors/slack/write-client';
import { PROVIDER_ORIGINS } from '../../shared/node/browser-session/providerOrigins';
import { slackHandle } from '../../source/payloads/slack';
import { runSlackSpec, type SlackSourceSpec } from '../slackSourceDriver';
import { runSlackHelperTurn, runSlackWork } from '../slackWorkQueue';
import { runSlackReactionWorker, slackReactionReason } from './slackReactionWorker';

const NOW = Date.UTC(2026, 8, 20);
const TEAM = 'T0001',
  SELF = 'U0001',
  DM = 'D1001';
const owned: Array<{ dir: string; db: Db }> = [];
afterEach(() => {
  for (const o of owned.splice(0)) {
    o.db.close();
    rmSync(o.dir, { recursive: true, force: true });
  }
});

/**
 * How the fake writer answers: `react` a Slack refusal code, `lost` (written, no answer) or `stale` (written, the
 * read-back failed); `status: 'unavailable'` makes the status read fail.
 */
interface Knobs {
  react?: string;
  status?: 'unavailable';
}

/** A Brief profile that imported a DM with one message from Ana (no reaction yet). */
async function setup(env: Knobs = {}, o: { hold?: boolean } = {}) {
  const db = open(':memory:');
  const dir = mkdtempSync(join(tmpdir(), 'brief-slack-react-'));
  owned.push({ dir, db });
  const a = activateSlack(db, {
    teamId: TEAM,
    userId: SELF,
    teamName: 'Acme',
    teamUrl: 'https://acme.slack.com/',
    enterpriseId: null,
    windowDays: 365,
    now: NOW,
  });
  const ts = `${Math.floor(NOW / 1000) - 3600}.000100`;
  const fake = createFakeWorkspaceSource({
    self: {
      team_id: TEAM,
      team_name: 'Acme',
      team_domain: 'acme',
      team_url: 'https://acme.slack.com/',
      enterprise_id: '',
      user_id: SELF,
      user_name: 'me',
    },
    conversations: [{ id: DM, kind: 'im', name: '', dmUser: 'U0002' }],
    messages: { [DM]: [{ ts, user: 'U0002', text: 'Lunch?' }] },
    users: [fakeSlackUser(SELF, 'Me', TEAM), fakeSlackUser('U0002', 'Ana Costa', TEAM)],
  });
  const spec: SlackSourceSpec = {
    kind: 'slack',
    sourceAccount: { id: a.id, key: a.key, generation: a.generation },
    storeDir: join(dir, 'store'),
    storeEpoch: a.storeEpoch,
    step: 'check',
    browser: { endpoint: '', account: { provider: 'slack', accountKey: a.key }, origins: PROVIDER_ORIGINS.slack },
  };
  const opts = {
    signal: new AbortController().signal,
    region: 'US',
    filesRoot: join(dir, 'files'),
    now: () => NOW,
    sleep: async () => {},
    workspaceSource: fake.source,
  };
  await runSlackSpec(db, { ...spec, step: 'catalog' }, opts);
  await runSlackSpec(db, spec, opts);
  const message = db
    .prepare('SELECT record_id,ts FROM slack_messages WHERE account_id=? AND conversation_id=? ORDER BY ts LIMIT 1')
    .get(a.id, DM) as { record_id: string; ts: string };
  // The worker's held workspace holds what the page's reads brought: the message, unless the test drops it.
  const held = heldSlackWorkspace(a.id, a.generation);
  const row = fake.held.view().chatMentionMessage(DM, message.ts, SELF)!;
  if (o.hold !== false) held.putMessage(row);
  const knobs: Knobs = { ...env };
  /** Slack's reactions of the message, as the fake writer keeps them. */
  let slackReactions: Array<{ name: string; users: string[]; count: number }> = [];
  const apply = (r: SlackReactionRequest): void => {
    const others = slackReactions.filter((x) => x.name !== r.name);
    slackReactions = r.action === 'add' ? [...others, { name: r.name, users: [r.selfId], count: 1 }] : others;
    if (o.hold !== false) held.putMessage({ ...row, reactions: JSON.stringify(slackReactions) });
  };
  const counts = { reacts: 0, reads: 0 };
  const writer = {
    react: vi.fn(async (r: SlackReactionRequest): Promise<SlackReactionOutcome> => {
      counts.reacts++;
      if (knobs.react && knobs.react !== 'lost' && knobs.react !== 'stale')
        return { state: 'rejected', code: knobs.react };
      apply(r);
      if (knobs.react === 'lost') return { state: 'uncertain' };
      return { state: 'confirmed', mirror: knobs.react === 'stale' ? 'stale' : 'fresh' };
    }),
    reactionStatus: vi.fn(async (): Promise<SlackReactionStatus> => {
      counts.reads++;
      return knobs.status === 'unavailable' ? { state: 'unavailable' } : { state: 'read', mirror: 'fresh' };
    }),
  };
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
  const run = (row: ReactionRequestRow, action: 'react' | 'status' = 'react', o: Partial<WorkerOptions> = {}) =>
    runSlackReactionWorker(db, { action, requestId: row.id }, spec, {
      signal: new AbortController().signal,
      client: writer,
      ...o,
    });
  return { db, a, spec, message, accept, reactionsOf, counts: () => ({ ...counts }), run, knobs };
}
type WorkerOptions = Parameters<typeof runSlackReactionWorker>[3];
/** A fake write client: `react` answers `outcome`, `reactionStatus` answers `status`. */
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
  const f = await setup({ react: code });
  const row = f.accept();
  await expect(f.run(row)).resolves.toEqual({ outcome: 'failed', reason, ingested: false });
  expect(reactionRequest(f.db, row.id)).toMatchObject({ state: 'failed', reason });
  expect(f.reactionsOf()).toEqual([]);
});

it('maps every other code: Brief codes are not dispatched, except a lost session', () => {
  expect(slackReactionReason('invalid-auth')).toBe('account-unavailable');
  for (const code of ['identity-mismatch', 'offline', 'rate-paused', 'usage', 'helper-missing', 'surprise_code'])
    expect(slackReactionReason(code), code).toBe('not-dispatched');
  expect(slackReactionReason('reactions-unsupported')).toBe('reactions-unsupported');
});

it('refuses an archived or non-member conversation inside the queue too, without a Slack call', async () => {
  for (const flag of ['is_archived=1', 'is_member=0']) {
    const f = await setup();
    f.db.prepare(`UPDATE slack_conversations SET ${flag} WHERE account_id=? AND conversation_id=?`).run(f.a.id, DM);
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
  const f = await setup({ react: 'lost' });
  const row = f.accept();
  await expect(f.run(row)).resolves.toEqual({ outcome: 'confirmed', ingested: true });
  expect(f.counts()).toEqual({ reacts: 1, reads: 1 });
  expect(f.reactionsOf()).toEqual([{ emoji: '+1', count: 1, self: true, users: [slackHandle(TEAM, SELF)] }]);
  expect(reactionRequest(f.db, row.id)).toBeNull();
});

it('when the read after a lost answer fails, the row stays unconfirmed and no react call follows', async () => {
  const f = await setup({ react: 'lost', status: 'unavailable' });
  const row = f.accept();
  await expect(f.run(row)).resolves.toEqual({ outcome: 'unconfirmed', ingested: false });
  expect(reactionRequest(f.db, row.id)).toMatchObject({ state: 'unconfirmed' });
  // A second react work for the same row is refused: only a status read may run for it.
  await f.run(row);
  expect(f.counts()).toEqual({ reacts: 1, reads: 1 });
  // The next read that works settles it.
  delete f.knobs.status;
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
  const fresh = await setup({ react: 'stale' });
  const second = fresh.accept();
  await expect(fresh.run(second)).resolves.toEqual({ outcome: 'confirmed', ingested: true });
  expect(fresh.counts()).toEqual({ reacts: 1, reads: 1 });
});

it('a confirmed write whose message the read-back does not hold settles confirmed and ingests nothing', async () => {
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
      conversationId: DM,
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

it('a work cut while it waits for the workspace turn was never sent: failed with not-dispatched', async () => {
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
// read-back that Brief cannot read (no held row, a changed key) settles confirmed with nothing ingested;
// why_new=group 5 review Minor 1; seam=client
describe('a read-back that Brief cannot store', () => {
  it('leaves the request unconfirmed when the fresh mirror has no row Brief can read', async () => {
    // The held workspace lost the message after the writer's answer.
    const f = await setup({}, { hold: false });
    const row = f.accept();
    const client = fakeClient({ state: 'confirmed', mirror: 'fresh' });
    await expect(f.run(row, 'react', { client })).resolves.toEqual({ outcome: 'unconfirmed', ingested: false });
    expect(reactionRequest(f.db, row.id)).toMatchObject({ state: 'unconfirmed' });
  });

  it('leaves the request unconfirmed when a read after a stale mirror cannot be stored', async () => {
    // The held workspace lost the message after the writer's answer.
    const f = await setup({}, { hold: false });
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
