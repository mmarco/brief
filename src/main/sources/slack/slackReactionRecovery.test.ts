/**
 * Slack reaction recovery (add-emoji-reactions-and-picker D3, D5): at launch a request that was never claimed was
 * never sent and settles `failed: 'not-dispatched'`; a request that may have reached Slack only reads Slack again;
 * after the account's next successful Slack work a not-confirmed request reads again. No `react` runs a second time.
 * The worker is the real reaction worker, run in process with a fake of the page's write client that changes the
 * worker's held message as Slack does.
 */
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';

const userData = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { join } = require('node:path') as typeof import('node:path');
  return mkdtempSync(join(tmpdir(), 'brief-slack-reaction-recovery-'));
});
vi.mock('electron', () => ({
  app: { getPath: () => userData, isPackaged: true, getLocaleCountryCode: () => 'US', getAppPath: () => '/app' },
}));

import { getSourceConnection } from '../../../db/source/sourceAccounts';
import { acceptReactionRequest, dismissReactionRequest, reactionRequest } from '../../../db/reactions/reactionRequests';
import { heldSlackWorkspace } from '../../../connectors/slack/browser/workspaceSource';
import type {
  SlackReactionOutcome,
  SlackReactionRequest,
  SlackReactionStatus,
} from '../../../connectors/slack/write-client';
import { createReactionWriterRegistry } from '../../reactions/reactionWriters';
import { runSlackReactionWorker } from '../../workers/slackReactionWorker';
import type { SlackReactionWork } from '../../workers/backfill-protocol';
import { createSlackSource } from './module';
import { ACME_KEY, slackHarness, type SlackHarness } from './testing/moduleHarness';

const NOW = Math.floor(Date.now() / 86_400_000) * 86_400_000;
const harnesses: SlackHarness[] = [];
afterEach(() => {
  for (const h of harnesses.splice(0)) h.dispose();
  rmSync(join(userData, 'connector-state'), { recursive: true, force: true });
});
afterAll(() => {
  rmSync(userData, { recursive: true, force: true });
});

/** A workspace that imported its DM, and a Slack source "launched" over the same profile with a reaction worker. */
async function launched() {
  const h = slackHarness({ userData, now: NOW });
  harnesses.push(h);
  await h.source.module.connect({});
  const accountId = h.events.find((e) => e.state === 'done')!.accountId!;
  h.source.setSelection(accountId, []);
  await h.idle();
  const { record_id: recordId, ts } = h.db
    .prepare('SELECT record_id,ts FROM slack_messages WHERE account_id=? AND conversation_id=? ORDER BY ts LIMIT 1')
    .get(accountId, 'D1001') as { record_id: string; ts: string };
  // The worker's held workspace holds what the page's reads brought.
  const generation = getSourceConnection(h.db, accountId).generation;
  const held = heldSlackWorkspace(accountId, generation);
  const row = h.sources.get(accountId)!.held.view().chatMentionMessage('D1001', ts, 'U0001')!;
  held.putMessage(row);
  /** How the fake writer answers: `react: 'lost'` writes and gives no answer; `status: 'unavailable'` fails the read. */
  const knobs: { react?: 'lost'; status?: 'unavailable' } = {};
  const counts = { reacts: 0, reads: 0 };
  let slackReactions: Array<{ name: string; users: string[]; count: number }> = [];
  const writer = {
    react: async (r: SlackReactionRequest): Promise<SlackReactionOutcome> => {
      counts.reacts++;
      slackReactions = [
        ...slackReactions.filter((x) => x.name !== r.name),
        { name: r.name, users: [r.selfId], count: 1 },
      ];
      held.putMessage({ ...row, reactions: JSON.stringify(slackReactions) });
      return knobs.react === 'lost' ? { state: 'uncertain' } : { state: 'confirmed', mirror: 'fresh' };
    },
    reactionStatus: async (): Promise<SlackReactionStatus> => {
      counts.reads++;
      return knobs.status === 'unavailable' ? { state: 'unavailable' } : { state: 'read', mirror: 'fresh' };
    },
  };
  const works: SlackReactionWork[] = [];
  const announce = vi.fn();
  const registry = createReactionWriterRegistry({ announce });
  const source = createSlackSource(h.ctx, {
    ...h.deps,
    reactionWriters: registry,
    reactWork: (work, spec, signal) => {
      works.push(work);
      return runSlackReactionWorker(h.db, work, spec, { signal, client: writer });
    },
  });
  const accept = (emoji: string, state: 'accepted' | 'dispatching' | 'unconfirmed', createdAt = NOW - 60_000) => {
    const result = acceptReactionRequest(h.db, {
      id: randomUUID(),
      source: 'slack',
      account_id: accountId,
      generation: getSourceConnection(h.db, accountId).generation,
      record_id: recordId,
      emoji,
      action: 'add',
      authorization_id: randomUUID(),
      request_digest: 'digest',
      created_at: createdAt,
    });
    if (!('row' in result)) throw new Error('refused');
    h.db.prepare('UPDATE message_reaction_requests SET state=? WHERE id=?').run(state, result.row.id);
    return result.row;
  };
  return { h, accountId, recordId, source, registry, works, announce, accept, counts: () => ({ ...counts }), knobs };
}

it('at launch settles a request that was never claimed as not dispatched, and only reads the others', async () => {
  const f = await launched();
  const never = f.accept('+1', 'accepted');
  const claimed = f.accept('tada', 'dispatching');
  const unsure = f.accept('eyes', 'unconfirmed');
  // A request of this launch is the handler's: recovery leaves it alone.
  const fresh = f.accept('rocket', 'accepted', NOW + 1);
  await f.source.module.afterReplay!();
  await f.source.reactions.quiesce();
  expect(reactionRequest(f.h.db, never.id)).toMatchObject({ state: 'failed', reason: 'not-dispatched' });
  // Slack holds neither reaction: the read settles both as not confirmed, failed.
  for (const row of [claimed, unsure])
    expect(reactionRequest(f.h.db, row.id)).toMatchObject({ state: 'failed', reason: 'not-confirmed' });
  expect(reactionRequest(f.h.db, fresh.id)).toMatchObject({ state: 'accepted' });
  expect(f.works.map((w) => w.action).sort()).toEqual(['status', 'status']);
  expect(f.counts()).toEqual({ reacts: 0, reads: 2 });
  expect(f.announce).toHaveBeenCalledWith(f.recordId);
  await f.source.module.stop!();
});

it('reads a not-confirmed request again after the next successful Slack check, and never writes again', async () => {
  const f = await launched();
  f.knobs.react = 'lost';
  f.knobs.status = 'unavailable';
  const row = f.accept('+1', 'accepted', NOW + 1);
  f.registry.writer('slack')!.dispatch(row);
  await f.source.reactions.quiesce();
  expect(reactionRequest(f.h.db, row.id)).toMatchObject({ state: 'unconfirmed' });
  expect(f.counts()).toEqual({ reacts: 1, reads: 1 });
  // Slack can be read again; a scheduled check of the account succeeds.
  delete f.knobs.react;
  delete f.knobs.status;
  const generation = getSourceConnection(f.h.db, f.accountId).generation;
  expect(await f.source.module.runScheduled!(f.accountId, generation, 'k')).toMatchObject({ state: 'completed' });
  await f.source.reactions.quiesce();
  expect(reactionRequest(f.h.db, row.id)).toBeNull();
  expect(f.counts()).toEqual({ reacts: 1, reads: 2 });
  expect(f.works.map((w) => w.action)).toEqual(['react', 'status']);
  expect(
    JSON.parse(
      (
        f.h.db.prepare('SELECT reactions_json FROM slack_messages WHERE record_id=?').get(f.recordId) as {
          reactions_json: string;
        }
      ).reactions_json,
    ),
  ).toMatchObject([{ emoji: '+1', count: 1, self: true }]);
  await f.source.module.stop!();
});

it('a failed read after a successful check leaves the request not confirmed for the next one', async () => {
  const f = await launched();
  const row = f.accept('+1', 'unconfirmed', NOW + 1);
  f.knobs.status = 'unavailable';
  const generation = getSourceConnection(f.h.db, f.accountId).generation;
  await f.source.module.runScheduled!(f.accountId, generation, 'k');
  await f.source.reactions.quiesce();
  expect(reactionRequest(f.h.db, row.id)).toMatchObject({ state: 'unconfirmed' });
  expect(f.counts()).toEqual({ reacts: 0, reads: 1 });
  await f.source.module.stop!();
});

// Value: protects=a request in flight when Brief crashed or was killed never stays pending for good: recovery marks it
// not confirmed in main first, so the user can dismiss it even when its read cannot run; fails_when=recover only starts
// the status read and that read changes nothing (no session, a changed generation); why_new=group 5 review IMPORTANT 1;
// seam=none
it.each(['no session', 'a changed generation'] as const)(
  'at launch a claimed request with %s is not confirmed, can be dismissed, and is never sent again',
  async (cause) => {
    const f = await launched();
    const claimed = f.accept('tada', 'dispatching');
    if (cause === 'no session') f.h.browser.states.set(ACME_KEY, 'sign-in-needed');
    else f.h.db.prepare('UPDATE source_connections SET generation=generation+1 WHERE account_id=?').run(f.accountId);
    await f.source.module.afterReplay!();
    await f.source.reactions.quiesce();
    expect(reactionRequest(f.h.db, claimed.id)).toMatchObject({ state: 'unconfirmed' });
    expect(f.works.some((w) => w.action === 'react')).toBe(false);
    expect(dismissReactionRequest(f.h.db, claimed.id)).toBe(true);
    expect(reactionRequest(f.h.db, claimed.id)).toBeNull();
    expect(f.counts().reacts).toBe(0);
    await f.source.module.stop!();
  },
);
