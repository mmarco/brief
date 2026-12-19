/**
 * Slack in main (add-slack-source; add-browser-session-sources tasks 8.7, 17.6): the picker before any history, the
 * scheduled check, the account rows, and keep/delete Disconnect with two workspaces side by side. The browser is a
 * fake port; the worker is the real driver run in process over a fake workspace source of each account.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const userData = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { join } = require('node:path') as typeof import('node:path');
  return mkdtempSync(join(tmpdir(), 'brief-slack-userdata-'));
});
vi.mock('electron', () => ({
  app: { getPath: () => userData, isPackaged: true, getLocaleCountryCode: () => 'US', getAppPath: () => '/app' },
}));

import { getSourceConnection } from '../../../db/source/sourceAccounts';
import { markSlackSessionLost, slackAccount, slackAccountKey } from '../../../db/slack/slackAccounts';
import { removeSourceRecords } from '../../../db/source/sourceRetention';
import { retentionOperations } from '../../../db/source/sourceRetentionOperations';
import { disconnectSource, type RetentionPorts } from '../../sourceRetention';
import { createSlackSource } from './module';
import { SLACK_NEEDS_SELECTION, SLACK_SESSION_LOST } from './status';
import { ACME_KEY, signedIn, slackHarness, type SlackHarness } from './testing/moduleHarness';

const NOW = Math.floor(Date.now() / 86_400_000) * 86_400_000;
const OTHER_KEY = slackAccountKey('T0002', 'U0009');
const harnesses: SlackHarness[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const h of harnesses.splice(0)) h.dispose();
  for (const dir of ['connector-state', 'source-files']) rmSync(join(userData, dir), { recursive: true, force: true });
});
afterAll(() => {
  rmSync(userData, { recursive: true, force: true });
});

function harness(): SlackHarness {
  const h = slackHarness({ userData, now: NOW });
  harnesses.push(h);
  return h;
}

/** The shared Disconnect path with this module's own stages, as main composes them (registry.ts retentionPortsFor). */
function ports(h: SlackHarness): RetentionPorts {
  const r = h.source.module.retention;
  return {
    quiesce: (_s, accountId) => r.quiesce(accountId),
    release: (_s, mode, replay, scope) => r.release(mode, replay, scope),
    deleteRecords: async (source, accountId) => {
      removeSourceRecords(h.db, source, accountId);
    },
    cleanupFiles: (_s, accountId) => r.cleanupFiles(accountId),
  };
}

/** Add Slack workspace as `team`/`user`; returns the account id once the sign-in is done. */
async function signIn(h: SlackHarness, team = 'T0001', user = 'U0001'): Promise<string> {
  h.browser.next = () => signedIn(team, user, team === 'T0001' ? 'Acme' : 'Other');
  h.events.length = 0;
  await h.source.module.connect({});
  const done = h.events.find((e) => e.state === 'done');
  if (!done?.accountId) throw new Error(`sign-in did not finish: ${JSON.stringify(h.events)}`);
  return done.accountId;
}

/** Add Slack workspace, then save the picker with #general so history imports. */
async function connected(h: SlackHarness, team = 'T0001', user = 'U0001'): Promise<string> {
  const accountId = await signIn(h, team, user);
  h.source.setSelection(accountId, [{ conversationId: 'C1001', selected: true }]);
  await h.idle();
  return accountId;
}

it('starts send recovery without holding initial scheduling behind its network work', async () => {
  const h = harness();
  await connected(h);
  let release!: () => void, entered!: () => void;
  const held = new Promise<void>((resolve) => {
      release = resolve;
    }),
    began = new Promise<void>((resolve) => {
      entered = resolve;
    });
  const source = createSlackSource(h.ctx, {
    ...h.deps,
    sendAttempts: async () => {
      entered();
      await held;
      return { items: [], nextCursor: null };
    },
  });
  let replayed = false;
  const replay = source.module.afterReplay!().then(() => {
    replayed = true;
  });
  await began;
  await new Promise<void>((resolve) => setImmediate(resolve));
  try {
    expect(replayed).toBe(true);
  } finally {
    release();
    await replay;
    await source.module.stop?.();
  }
});

describe('the picker and the first import', () => {
  it('reads nothing before the picker is saved, then the first check imports the chosen conversations and the DMs', async () => {
    const h = harness();
    const accountId = await signIn(h);
    // The sign-in read the catalog only.
    expect(h.sources.get(accountId)!.calls).toEqual(['catalog', 'counts', 'suggest']);
    expect(
      await h.source.module.runScheduled!(accountId, getSourceConnection(h.db, accountId).generation, 'k'),
    ).toEqual({ state: 'completed' });
    expect(h.count('SELECT count(*) n FROM slack_messages')).toBe(0);
    expect(h.rows()).toEqual([[ACME_KEY, 'importing', SLACK_NEEDS_SELECTION]]);
    h.source.setSelection(accountId, [{ conversationId: 'C1001', selected: true }]);
    await h.idle();
    // #general (2) and the DM with Ana (1).
    expect(h.count('SELECT count(*) n FROM slack_messages WHERE account_id=?', accountId)).toBe(3);
    expect(h.rows()).toEqual([[ACME_KEY, 'connected', null]]);
  });

  it('account rows read an empty catalog without assigning an account state', () => {
    const h = harness();
    expect(h.source.accountRows()).toEqual([]);
  });

  // Value: protects=Slack keeps no failure text in memory: a row reads the sync status and the catalog
  // (make-source-imports-resilient D10, 9.4); fails_when=the source gives a failure hook that sets a row text;
  // why_new=task 9.4; seam=none
  it('gives no failure text of its own: a connected row has no note', async () => {
    const h = harness();
    await connected(h);
    expect(h.source).not.toHaveProperty('failure');
    expect(h.rows()).toEqual([[ACME_KEY, 'connected', null]]);
  });
});

describe('Slack scheduled checks', () => {
  it('returns the worker account outcome for a verified source read', async () => {
    const h = harness();
    const accountId = await connected(h);
    const generation = getSourceConnection(h.db, accountId).generation;
    const outcome = { accountId, generation, state: 'completed' as const, recoveryOperation: 'slack.listMessages' };
    vi.spyOn(h.ctx, 'backfill').mockResolvedValueOnce({
      batchesProcessed: 1,
      contactsSeen: 0,
      contentSeen: 0,
      durationMs: 1,
      accountOutcomes: [outcome],
    });
    expect(await h.source.module.runScheduled!(accountId, generation, 'verified')).toMatchObject({
      state: 'completed',
      accountOutcomes: [outcome],
    });
  });
  it('a workspace whose page is not connected is blocked for Sign in again, and Slack is asked nothing', async () => {
    const h = harness();
    const accountId = await connected(h);
    h.browser.states.set(ACME_KEY, 'sign-in-needed');
    const calls = h.sources.get(accountId)!.calls.length;
    expect(
      await h.source.module.runScheduled!(accountId, getSourceConnection(h.db, accountId).generation, 'k'),
    ).toMatchObject({ state: 'blocked', reason: 'reconnect-required', errorCode: 'slack-session-missing' });
    expect(h.sources.get(accountId)!.calls).toHaveLength(calls);
  });

  it('Slack ending the session asks to Sign in again and keeps the records', async () => {
    const h = harness();
    const accountId = await connected(h);
    const messages = h.count('SELECT count(*) n FROM slack_messages');
    markSlackSessionLost(h.db, accountId, slackAccount(h.db, accountId)!.epoch, NOW);
    expect(
      await h.source.module.runScheduled!(accountId, getSourceConnection(h.db, accountId).generation, 'k'),
    ).toMatchObject({ state: 'blocked', reason: 'reconnect-required', errorCode: 'slack-invalid-auth' });
    expect(h.rows()).toEqual([[ACME_KEY, 'reconnect-needed', SLACK_SESSION_LOST]]);
    expect(h.count('SELECT count(*) n FROM slack_messages')).toBe(messages);
  });
});

describe('Slack Disconnect', () => {
  it('keep: disabled, the work folder gone, records retained', async () => {
    const h = harness();
    const accountId = await connected(h);
    const storeId = slackAccount(h.db, accountId)!.account_id;
    const messages = h.count('SELECT count(*) n FROM slack_messages');
    expect(await disconnectSource(h.db, 'slack', 'keep', ports(h), accountId)).toEqual({ cleanup: 'complete' });
    expect(getSourceConnection(h.db, accountId).enabled).toBe(0);
    expect(existsSync(join(h.storesRoot, storeId))).toBe(false);
    expect(slackAccount(h.db, accountId)).toBeUndefined();
    expect(h.count('SELECT count(*) n FROM slack_messages')).toBe(messages);
    expect(retentionOperations(h.db)).toEqual([]);
    expect(h.rows()).toEqual([[ACME_KEY, 'disconnected-retained', null]]);
  });

  it('delete: the same release, then records go and the operation completes', async () => {
    const h = harness();
    const accountId = await connected(h);
    expect(await disconnectSource(h.db, 'slack', 'delete', ports(h), accountId)).toEqual({ cleanup: 'complete' });
    expect(readdirSync(h.storesRoot)).toEqual([]);
    expect(h.count('SELECT count(*) n FROM slack_messages')).toBe(0);
    expect(h.count("SELECT count(*) n FROM source_records WHERE account_id=? AND state='live'", accountId)).toBe(0);
    expect(retentionOperations(h.db)).toEqual([]);
  });

  it('two workspaces: disconnecting one deletes only its data and leaves the other importing', async () => {
    const h = harness();
    const first = await connected(h);
    const second = await connected(h, 'T0002', 'U0009');
    expect(second).not.toBe(first);
    const secondStore = slackAccount(h.db, second)!.account_id;
    const secondMessages = h.count('SELECT count(*) n FROM slack_messages WHERE account_id=?', second);
    expect(secondMessages).toBeGreaterThan(0);
    expect(await disconnectSource(h.db, 'slack', 'delete', ports(h), first)).toEqual({ cleanup: 'complete' });
    expect(readdirSync(h.storesRoot)).toEqual([secondStore]);
    expect(h.count('SELECT count(*) n FROM slack_messages WHERE account_id=?', second)).toBe(secondMessages);
    expect(getSourceConnection(h.db, second).enabled).toBe(1);
    expect(
      await h.source.module.runScheduled!(second, getSourceConnection(h.db, second).generation, 'k2'),
    ).toMatchObject({ state: 'completed' });
    expect(h.rows()).toEqual([
      [ACME_KEY, 'disconnected-retained', null],
      [OTHER_KEY, 'connected', null],
    ]);
  });

  it('boot removes work folders no account holds', async () => {
    const h = harness();
    const accountId = await connected(h);
    const storeId = slackAccount(h.db, accountId)!.account_id;
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(h.storesRoot, 'stray'), { recursive: true });
    await h.source.module.afterReplay!();
    expect(readdirSync(h.storesRoot).sort()).toEqual([storeId]);
  });
});
