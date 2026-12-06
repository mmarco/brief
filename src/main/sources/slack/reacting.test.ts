/**
 * The Slack reaction writer in main (add-emoji-reactions-and-picker D3): the checks before the queue, the hand-off
 * to the worker, the settle when the work breaks, and `canReact` for reader pages.
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  acceptReactionRequest,
  dismissReactionRequest,
  reactionRequest,
  type ReactionRequestRow,
} from '../../../db/reactions/reactionRequests';
import { markSlackSessionLost, pauseSlack, slackAccount } from '../../../db/slack/slackAccounts';
import { setSourceEnabled } from '../../../db/source/sourceAccounts';
import { catalogEntry, party, slackHarness, slackMessage, slackTs, type SlackHarness } from '../../../db/testing/slack';
import { createSlacrawlDb } from '../../../connectors/slack/testing/slacrawlDb';
import { slackStoreHasReactions } from '../../../connectors/slack/slacrawl-client';
import type { SlackReactionResult, SlackReactionWork } from '../../workers/backfill-protocol';
import { createReactionWriterRegistry, withReactionAvailability } from '../../reactions/reactionWriters';
import { createSlackReacting } from './reacting';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A profile with one DM message and one #general message, and a helper store at `ext`. */
function setup(o: { ext?: number; execute?: (work: SlackReactionWork) => Promise<SlackReactionResult | null> } = {}) {
  const h: SlackHarness = slackHarness([catalogEntry('D1', 'im'), catalogEntry('C1', 'channel')]);
  const ana = party('U1ANA', 'Anna');
  h.send([
    slackMessage({ conversation: 'D1', kind: 'im', ts: slackTs(1_700_000_100), from: ana, to: [ana] }),
    slackMessage({ conversation: 'C1', ts: slackTs(1_700_000_200), from: ana }),
  ]);
  const recordOf = (conversation: string) =>
    (
      h.db.prepare('SELECT record_id FROM slack_messages WHERE conversation_id=?').get(conversation) as {
        record_id: string;
      }
    ).record_id;
  const dir = mkdtempSync(join(tmpdir(), 'brief-slack-reacting-'));
  dirs.push(dir);
  const store = createSlacrawlDb(join(dir, 'store'));
  store.prepare('UPDATE brief_ext SET version=? WHERE id=1').run(o.ext ?? 7);
  store.close();
  const execute = vi.fn(
    o.execute ?? (async (): Promise<SlackReactionResult | null> => ({ outcome: 'confirmed', ingested: true })),
  );
  const announce = vi.fn(),
    published = vi.fn(),
    storeHasReactions = vi.fn((storeDir: string) => slackStoreHasReactions(storeDir));
  const reacting = createSlackReacting({
    db: () => h.db,
    now: () => Date.now(),
    storeDir: (accountId) => (slackAccount(h.db, accountId) ? join(dir, 'store') : null),
    storeHasReactions,
    execute: (work, _accountId, _signal) => execute(work),
    announce,
    published,
  });
  const accept = (recordId: string, emoji = '+1', action: 'add' | 'remove' = 'add'): ReactionRequestRow => {
    const result = acceptReactionRequest(h.db, {
      id: randomUUID(),
      source: 'slack',
      account_id: h.account,
      generation: 1,
      record_id: recordId,
      emoji,
      action,
      authorization_id: randomUUID(),
      request_digest: 'digest',
      created_at: Date.now(),
    });
    if (!('row' in result)) throw new Error('refused');
    return result.row;
  };
  return {
    h,
    db: h.db,
    dm: recordOf('D1'),
    channel: recordOf('C1'),
    reacting,
    execute,
    announce,
    published,
    accept,
    storeHasReactions,
  };
}

it('hands an accepted request to the worker one time and announces the record after it', async () => {
  const f = setup();
  const row = f.accept(f.dm);
  f.reacting.writer.dispatch(row);
  await f.reacting.quiesce();
  expect(f.execute).toHaveBeenCalledTimes(1);
  expect(f.execute).toHaveBeenCalledWith({ action: 'react', requestId: row.id });
  expect(f.announce).toHaveBeenCalledWith(f.dm);
  expect(f.published).toHaveBeenCalledWith(f.h.account);
});

it.each([
  ['an archived conversation', 'is_archived=1', 'archived'],
  ['a conversation the user left', 'is_member=0', 'not-member'],
  ['an unavailable conversation', 'unavailable_at=1', 'target-unavailable'],
] as const)('refuses %s before the queue with no helper call', async (_label, flag, reason) => {
  const f = setup();
  f.db.prepare(`UPDATE slack_conversations SET ${flag} WHERE conversation_id='D1'`).run();
  const row = f.accept(f.dm);
  f.reacting.writer.dispatch(row);
  await f.reacting.quiesce();
  expect(f.execute).not.toHaveBeenCalled();
  expect(reactionRequest(f.db, row.id)).toMatchObject({ state: 'failed', reason });
  expect(f.announce).toHaveBeenCalledWith(f.dm);
});

it('refuses with rate-limited while the account is paused, from its paused_until as a send does', async () => {
  const f = setup();
  pauseSlack(f.db, f.h.account, Date.now() + 60_000);
  const row = f.accept(f.dm);
  f.reacting.writer.dispatch(row);
  await f.reacting.quiesce();
  expect(f.execute).not.toHaveBeenCalled();
  expect(reactionRequest(f.db, row.id)).toMatchObject({ state: 'failed', reason: 'rate-limited' });
});

it('refuses a store without the reaction commands as reactions-unsupported', async () => {
  const f = setup({ ext: 6 });
  const row = f.accept(f.dm);
  f.reacting.writer.dispatch(row);
  await f.reacting.quiesce();
  expect(f.execute).not.toHaveBeenCalled();
  expect(reactionRequest(f.db, row.id)).toMatchObject({ state: 'failed', reason: 'reactions-unsupported' });
});

it('settles failed with account-unavailable when the account has no session to run with', async () => {
  const f = setup({ execute: async () => null });
  const row = f.accept(f.dm);
  f.reacting.writer.dispatch(row);
  await f.reacting.quiesce();
  expect(reactionRequest(f.db, row.id)).toMatchObject({ state: 'failed', reason: 'account-unavailable' });
});

it('settles a broken work by what it left: never claimed is not dispatched, claimed is not confirmed', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  let claimed = false;
  const f = setup({
    execute: async (work) => {
      if (claimed)
        f.db.prepare("UPDATE message_reaction_requests SET state='dispatching' WHERE id=?").run(work.requestId);
      throw new Error('worker exited');
    },
  });
  const first = f.accept(f.dm);
  f.reacting.writer.dispatch(first);
  await f.reacting.quiesce();
  expect(reactionRequest(f.db, first.id)).toMatchObject({ state: 'failed', reason: 'not-dispatched' });
  claimed = true;
  const second = f.accept(f.channel);
  f.reacting.writer.dispatch(second);
  await f.reacting.quiesce();
  expect(reactionRequest(f.db, second.id)).toMatchObject({ state: 'unconfirmed' });
  // Main's log names the failure by its code only, never the error's text.
  expect(warn.mock.calls).toEqual([
    ['[slack] reaction work failed:', expect.not.stringContaining('worker exited')],
    ['[slack] reaction work failed:', expect.not.stringContaining('worker exited')],
  ]);
  warn.mockRestore();
});

it('dispatches one request one time, however often dispatch is called', async () => {
  let finish!: () => void;
  const f = setup({
    execute: () =>
      new Promise<SlackReactionResult>((resolve) => {
        finish = () => resolve({ outcome: 'confirmed', ingested: false });
      }),
  });
  const row = f.accept(f.dm);
  f.reacting.writer.dispatch(row);
  f.reacting.writer.dispatch(row);
  await new Promise((r) => setImmediate(r));
  finish();
  await f.reacting.quiesce();
  expect(f.execute).toHaveBeenCalledTimes(1);
});

// Value: protects=a not-confirmed request whose read cannot settle it does not start a Slack API read after every
// successful work turn for as long as the app runs; fails_when=afterWork starts a status read for each unconfirmed
// row with no bound; why_new=final review F10; seam=deps.now
it('reads a not-confirmed request at most once in 5 minutes and 6 times in one launch, and it stays dismissable', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(1_800_000_000_000);
    const f = setup({ execute: async () => ({ outcome: 'unchanged', ingested: false }) });
    const row = f.accept(f.dm);
    f.db.prepare("UPDATE message_reaction_requests SET state='unconfirmed' WHERE id=?").run(row.id);
    const turn = async (): Promise<void> => {
      f.reacting.afterWork(f.h.account);
      await f.reacting.quiesce();
    };
    await turn();
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(f.execute).toHaveBeenLastCalledWith({ action: 'status', requestId: row.id });
    // More successful work in the next 5 minutes reads nothing again.
    await turn();
    vi.advanceTimersByTime(4 * 60_000);
    await turn();
    expect(f.execute).toHaveBeenCalledTimes(1);
    for (let read = 2; read <= 6; read++) {
      vi.advanceTimersByTime(5 * 60_000);
      await turn();
      expect(f.execute).toHaveBeenCalledTimes(read);
    }
    // After 6 reads in this launch the request stays not confirmed, with no more reads, and can be dismissed.
    vi.advanceTimersByTime(60 * 60_000);
    await turn();
    expect(f.execute).toHaveBeenCalledTimes(6);
    expect(reactionRequest(f.db, row.id)).toMatchObject({ state: 'unconfirmed' });
    expect(dismissReactionRequest(f.db, row.id)).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it('canReact covers the account, the store and the conversation, and never throws', () => {
  const f = setup();
  expect(f.reacting.writer.canReact(f.db, f.dm)).toEqual({ ok: true });
  f.db.prepare("UPDATE slack_conversations SET is_archived=1 WHERE conversation_id='C1'").run();
  expect(f.reacting.writer.canReact(f.db, f.channel)).toEqual({ ok: false, reason: 'archived' });
  f.db.prepare("UPDATE slack_conversations SET is_archived=0,is_member=0 WHERE conversation_id='C1'").run();
  expect(f.reacting.writer.canReact(f.db, f.channel)).toEqual({ ok: false, reason: 'not-member' });
  expect(f.reacting.writer.canReact(f.db, 'no-such-record')).toEqual({ ok: false, reason: 'target-unavailable' });
  const closed = setup();
  closed.db.close();
  expect(closed.reacting.writer.canReact(closed.db, closed.dm)).toEqual({ ok: false, reason: 'helper-unavailable' });
});

it('canReact reports a paused, signed-out or disabled account, and a store without reactions', async () => {
  const paused = setup();
  pauseSlack(paused.db, paused.h.account, Date.now() + 60_000);
  expect(paused.reacting.writer.canReact(paused.db, paused.dm)).toEqual({ ok: false, reason: 'rate-limited' });
  const lost = setup();
  markSlackSessionLost(lost.db, lost.h.account, slackAccount(lost.db, lost.h.account)!.store_epoch, Date.now());
  expect(lost.reacting.writer.canReact(lost.db, lost.dm)).toEqual({ ok: false, reason: 'account-unavailable' });
  const off = setup();
  setSourceEnabled(off.db, off.h.account, false);
  expect(off.reacting.writer.canReact(off.db, off.dm)).toEqual({ ok: false, reason: 'account-unavailable' });
  const old = setup({ ext: 5 });
  expect(old.reacting.writer.canReact(old.db, old.dm)).toEqual({ ok: false, reason: 'reactions-unsupported' });
});

it('canReact reads the helper store at most once for a page of messages', () => {
  const f = setup();
  for (let i = 0; i < 50; i++) f.reacting.writer.canReact(f.db, i % 2 ? f.dm : f.channel);
  expect(f.storeHasReactions).toHaveBeenCalledTimes(1);
});

it('registers as the Slack writer: the live detail overlay asks it', () => {
  const f = setup();
  const registry = createReactionWriterRegistry({ announce: vi.fn() });
  registry.register(f.reacting.writer);
  f.db.prepare("UPDATE slack_conversations SET is_archived=1 WHERE conversation_id='D1'").run();
  expect(withReactionAvailability(registry, f.db, { source: 'slack', id: f.dm } as never)).toMatchObject({
    canReact: { ok: false, reason: 'archived' },
  });
});
