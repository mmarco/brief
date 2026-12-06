/**
 * Slack in main (add-slack-source): sign-in through Brief's window (D116),
 * Sign in again as another user, the credential saved before the account is
 * enabled, the pace pause in the scheduler, keep/delete Disconnect with the
 * release of D121 (offline, behind a proxy, crash and boot replay) and two
 * workspaces side by side. The worker is the real driver run in process over
 * the in-process slacrawl fake.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
import { slackAccount, slackAccounts } from '../../../db/slack/slackAccounts';
import { markSlackEmojiHeld, reconcileSlackEmoji } from '../../../db/slack/slackEmoji';
import { setSlackSelection } from '../../../db/slack/slackConversations';
import { acceptSourceRetention, removeSourceRecords } from '../../../db/source/sourceRetention';
import { retentionOperations } from '../../../db/source/sourceRetentionOperations';
import { FIXTURE_CONVERSATIONS as C, FIXTURE_TEAMS } from '../../../connectors/slack/fixture-core.mjs';
import {
  disconnectSource,
  replaySourceRetention,
  retrySourceRetention,
  type RetentionPorts,
} from '../../sourceRetention';
import { createDevFixtures } from '../../devFixtures';
import { installDevFixtures } from '../../devFixturePort';
import { SourceSyncScheduler, type SyncClock, type SyncDue, type SyncRunResult } from '../../sourceSyncScheduler';
import { identitySlackCipher, loadSlackCredential, saveSlackCredential, slackCredentialPath } from './credential';
import { createSlackSource } from './module';
import { createSlackRuntime } from './runtime';
import { createSlackConnection } from './connection';
import { createSlackPicker } from './picker';
import { createSlackChecks } from './checks';
import { createSlackFiles } from './files';
import { createSlackDisconnect } from './disconnect';
import { createSlackAccountRows } from './accountRows';
import {
  SLACK_SESSION_LEFT_SIGNED_IN,
  SLACK_SESSION_UNREADABLE,
  SLACK_SIGNOUT_UNCONFIRMED,
  SLACK_SIGNOUT_UNREADABLE,
  slackFailure,
} from './status';
import { SLACK_PAUSE_MS } from '../../slackSourceDriver';
import { safeSyncError } from '../../sourceSyncErrors';
import { blockedReasonFor, recordExplicitSyncResult, sourceSyncPort } from '../../sourceSyncRuntime';
import {
  initializeSourceSyncSchedule,
  listSourceSyncHealth,
  recordSourceSyncOutcome,
} from '../../../db/source/sourceSyncSchedule';
import type { BackfillSpec, RunBackfillResult } from '../../workers/backfill-protocol';
import {
  SECRET_HANDOFF_KEY,
  SECRET_PARTS,
  SECRET_SESSION,
  slackHarness,
  type SlackHarness,
} from './testing/moduleHarness';
import { SourceContractError } from '../../../source/contract';

const NOW = Math.floor(Date.now() / 86_400_000) * 86_400_000;
const stateDir = join(userData, 'connector-state');
const harnesses: SlackHarness[] = [];
afterEach(() => {
  installDevFixtures(null);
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
/** Sign-in states with repeated `reading-catalog` updates (catalog progress, show-import-progress D7) collapsed. */
const signInStates = (events: ReadonlyArray<{ state: string }>): string[] =>
  events.map((e) => e.state).filter((st, i, all) => st !== 'reading-catalog' || all[i - 1] !== 'reading-catalog');
const credentialFile = (key: string): string => slackCredentialPath(stateDir, key);
const DEFAULT_KEY = `slack:${FIXTURE_TEAMS.default.team}:${FIXTURE_TEAMS.default.self}`;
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
const SECOND_KEY = `slack:${FIXTURE_TEAMS.second.team}:${FIXTURE_TEAMS.second.self}`;

describe('named Slack source collaborators', () => {
  it('runtime owns process-only session state per composition', () => {
    const h = harness();
    const first = createSlackRuntime(h.ctx, h.deps);
    const second = createSlackRuntime(h.ctx, h.deps);
    first.unreadable.add('workspace');
    expect(second.unreadable.has('workspace')).toBe(false);
  });

  it('connection verifies a pasted session and leaves the window unopened', async () => {
    const h = harness();
    const connection = createSlackConnection(createSlackRuntime(h.ctx, h.deps), vi.fn());
    await connection.connect({ slackSession: SECRET_SESSION });
    expect(h.events.at(-1)).toMatchObject({ state: 'done' });
    expect(h.openWindow).not.toHaveBeenCalled();
    expect(connection.signInLink('https://slack.com/')).toEqual({ ok: false });
  });

  it('picker saves a selection and starts the check once', async () => {
    const h = harness();
    await h.source.module.connect({});
    const accountId = h.events.find((e) => e.state === 'done')!.accountId!;
    const startImport = vi.fn();
    const picker = createSlackPicker(createSlackRuntime(h.ctx, h.deps), startImport);
    expect(picker.picker(accountId).catalog.state).toBe('ready');
    picker.setSelection(accountId, [{ conversationId: C.dm, selected: true }]);
    expect(startImport).toHaveBeenCalledOnce();
  });

  it('checks contact nothing before the picker is confirmed', async () => {
    const h = harness();
    await h.source.module.connect({});
    const accountId = h.events.find((e) => e.state === 'done')!.accountId!;
    const checks = createSlackChecks(createSlackRuntime(h.ctx, h.deps), vi.fn());
    const before = h.helperCalls.length;
    expect(await checks.runScheduled(accountId, getSourceConnection(h.db, accountId).generation, 'k')).toEqual({
      state: 'completed',
    });
    expect(h.helperCalls).toHaveLength(before);
  });

  it('files frees a retained workspace locally after Disconnect', async () => {
    const h = harness();
    const accountId = await connected(h);
    await disconnectSource(h.db, 'slack', 'keep', ports(h), accountId);
    const files = createSlackFiles(createSlackRuntime(h.ctx, h.deps));
    const before = h.helperCalls.length;
    await files.freeFiles(accountId);
    expect(h.helperCalls).toHaveLength(before);
  });

  it('disconnect releases the credential and helper store for one workspace', async () => {
    const h = harness();
    await h.source.module.connect({});
    const accountId = h.events.find((e) => e.state === 'done')!.accountId!;
    const storeId = slackAccount(h.db, accountId)!.store_id;
    const disconnect = createSlackDisconnect(createSlackRuntime(h.ctx, h.deps));
    await disconnect.retention.release('keep', false, {
      accountIds: [accountId],
      allAccounts: false,
      accountKeys: [DEFAULT_KEY],
    });
    expect(existsSync(credentialFile(DEFAULT_KEY))).toBe(false);
    expect(existsSync(join(h.storesRoot, storeId))).toBe(false);
  });

  // erase-helper-cached-records: Disconnect never races a helper erase of the workspace's store.
  it('quiesce ends and awaits an in-flight helper erase, and a disabled workspace starts none', async () => {
    const h = harness();
    const accountId = await connected(h);
    const store = (h.db.prepare('SELECT store_id,team_id FROM slack_accounts WHERE account_id=?').get(accountId) ??
      {}) as {
      store_id: string;
      team_id: string;
    };
    let aborted = false;
    let started!: () => void;
    const began = new Promise<void>((resolve) => {
      started = resolve;
    });
    const source = createSlackSource(h.ctx, {
      ...h.deps,
      eraseMessage: (_work, signal) =>
        new Promise((_resolve, reject) => {
          started();
          signal.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('slack-cancelled'));
          });
        }),
    });
    const target = {
      source: 'slack' as const,
      jobId: 'job-1',
      accountId,
      storeId: store.store_id,
      teamId: store.team_id,
      conversationId: C.dm,
      ts: '1700000000.000100',
    };
    const erase = source.helperErase(target);
    await began;
    await source.module.retention.quiesce?.(accountId);
    expect(aborted).toBe(true);
    await expect(erase).rejects.toThrow('slack-cancelled');
    h.db.prepare('UPDATE source_connections SET enabled=0 WHERE account_id=?').run(accountId);
    await expect(source.helperErase(target)).rejects.toThrow('slack-erase-unavailable');
    await source.module.stop?.();
  });

  // add-slack-custom-emoji-images D7: saved custom emoji follow the workspace's retention.
  describe('custom emoji and Disconnect', () => {
    const emojiDir = (accountId: string) => join(userData, 'slack-emoji', accountId);
    function saved(h: SlackHarness, accountId: string): void {
      reconcileSlackEmoji(
        h.db,
        accountId,
        [{ name: 'chef-kiss', url: 'https://emoji.slack-edge.com/T/chef-kiss/1.png', alias_for: null }],
        NOW,
      );
      markSlackEmojiHeld(
        h.db,
        accountId,
        'chef-kiss',
        { relativePath: `${accountId}/abc.png`, contentType: 'image/png', animated: false },
        NOW,
      );
      mkdirSync(emojiDir(accountId), { recursive: true });
      writeFileSync(join(emojiDir(accountId), 'abc.png'), 'x');
    }
    const rows = (h: SlackHarness, accountId: string) =>
      h.db.prepare('SELECT count(*) n FROM slack_emoji WHERE account_id=?').get(accountId);

    const emojiSteps = (h: SlackHarness) =>
      h.backfill.mock.calls.map(([spec]) => (spec as { step: string }).step).filter((step) => step.startsWith('emoji'));
    const held = (h: SlackHarness, accountId: string) =>
      h.db
        .prepare(
          "SELECT name,relative_path path FROM slack_emoji WHERE account_id=? AND state='held' AND url IS NOT NULL ORDER BY name",
        )
        .all(accountId) as Array<{ name: string; path: string }>;

    it('the first import reads the emoji list and saves every image in the background', async () => {
      const h = harness();
      const accountId = await connected(h);
      expect(held(h, accountId).map((r) => r.name)).toEqual(['chef-kiss', 'party-blob']);
      for (const r of held(h, accountId)) expect(existsSync(join(userData, 'slack-emoji', r.path))).toBe(true);
      // One list read, one batch that saved both images: nothing was left for a second batch.
      expect(emojiSteps(h)).toEqual(['emoji', 'emoji-files']);
      expect(h.rows().map((r) => r[1])).toEqual(['connected']);
      rmSync(join(userData, 'slack-emoji'), { recursive: true, force: true });
    });

    it('a scheduled check starts no emoji run while the list is fresh and nothing is pending, and one after 24 hours', async () => {
      const h = harness();
      const accountId = await connected(h);
      const generation = () => getSourceConnection(h.db, accountId).generation;
      await h.source.module.runScheduled!(accountId, generation(), 'k1');
      await h.idle();
      expect(emojiSteps(h)).toEqual(['emoji', 'emoji-files']);
      h.clock.now += 24 * 60 * 60_000;
      await h.source.module.runScheduled!(accountId, generation(), 'k2');
      await h.idle();
      expect(emojiSteps(h)).toEqual(['emoji', 'emoji-files', 'emoji']);
      rmSync(join(userData, 'slack-emoji'), { recursive: true, force: true });
    });

    it('images that cannot be reached stop the batches until the next check, with no failure on the row', async () => {
      const h = harness();
      h.env.SLACRAWL_STUB_EMOJI_FETCH = 'unreachable';
      const accountId = await connected(h);
      expect(emojiSteps(h)).toEqual(['emoji', 'emoji-files']);
      expect(held(h, accountId)).toEqual([]);
      expect(h.rows().map((r) => r[1])).toEqual(['connected']);
      delete h.env.SLACRAWL_STUB_EMOJI_FETCH;
      await h.source.module.runScheduled!(accountId, getSourceConnection(h.db, accountId).generation, 'k1');
      await h.idle();
      expect(held(h, accountId).map((r) => r.name)).toEqual(['chef-kiss', 'party-blob']);
      rmSync(join(userData, 'slack-emoji'), { recursive: true, force: true });
    });

    // interleave-slack-emoji-downloads D2: a run that gave way is followed by another run.
    it('goes on after a run that gave way to other work, until the images are saved', async () => {
      const h = harness();
      const real = h.backfill.getMockImplementation()!;
      let gaveWay = 0;
      h.backfill.mockImplementation(async (spec: BackfillSpec, signal?: AbortSignal) => {
        if (spec.kind === 'slack' && spec.step === 'emoji-files' && gaveWay++ === 0)
          return { emojiPending: true, emojiMoved: false, yielded: true } as unknown as RunBackfillResult;
        return real(spec, signal);
      });
      const accountId = await connected(h);
      expect(emojiSteps(h)).toEqual(['emoji', 'emoji-files', 'emoji-files']);
      expect(held(h, accountId).map((r) => r.name)).toEqual(['chef-kiss', 'party-blob']);
      rmSync(join(userData, 'slack-emoji'), { recursive: true, force: true });
    });

    it('Disconnect ends an emoji run of the workspace', async () => {
      const h = harness();
      const accountId = await connected(h);
      await h.source.module.retention.quiesce?.(accountId);
      expect(h.runs.running(`slack:emoji:${accountId}`)).toBeFalsy();
      rmSync(join(userData, 'slack-emoji'), { recursive: true, force: true });
    });

    it('Disconnect that keeps the data keeps the emoji rows and files', async () => {
      const h = harness();
      const accountId = await connected(h);
      saved(h, accountId);
      // The import's own emoji runs listed the fixture's three; the names and the saved files all stay.
      const before = rows(h, accountId);
      expect(before).toEqual({ n: 3 });
      expect(await disconnectSource(h.db, 'slack', 'keep', ports(h), accountId)).toEqual({ cleanup: 'complete' });
      expect(rows(h, accountId)).toEqual(before);
      expect(existsSync(join(emojiDir(accountId), 'abc.png'))).toBe(true);
      rmSync(join(userData, 'slack-emoji'), { recursive: true, force: true });
    });

    it('Disconnect that deletes the data deletes the emoji rows and the directory', async () => {
      const h = harness();
      const accountId = await connected(h);
      saved(h, accountId);
      expect(await disconnectSource(h.db, 'slack', 'delete', ports(h), accountId)).toEqual({ cleanup: 'complete' });
      expect(rows(h, accountId)).toEqual({ n: 0 });
      expect(existsSync(emojiDir(accountId))).toBe(false);
    });
  });

  it('account rows read an empty catalog without assigning an account state', () => {
    const h = harness();
    expect(createSlackAccountRows(createSlackRuntime(h.ctx, h.deps))()).toEqual([]);
  });
});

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

/** Add Slack workspace, then save the picker with the DM so history imports. */
async function connected(h: SlackHarness): Promise<string> {
  await h.source.module.connect({});
  const done = h.events.find((e) => e.state === 'done');
  if (!done?.accountId)
    throw new Error(`sign-in did not finish: ${JSON.stringify(h.events.map((e) => [e.state, e.error]))}`);
  h.source.setSelection(done.accountId, [{ conversationId: C.dm, selected: true }]);
  await h.idle();
  return done.accountId;
}

/** Secure storage that refuses to decrypt from now on (a re-signed bundle); counts the attempts. */
function unreadableCipher(h: SlackHarness): { count: number } {
  const decrypts = { count: 0 };
  h.cipher.current = {
    encrypt: async (t) => Buffer.from(t, 'utf8'),
    decrypt: async () => {
      decrypts.count++;
      throw new Error('keychain refused');
    },
  };
  return decrypts;
}

describe('Slack sign-in in main', () => {
  it('Add Slack workspace signs in through the window, verifies, saves the credential and reads only the catalog', async () => {
    const h = harness();
    const state = await h.source.module.connect({});
    expect(state.status).toBe('connected');
    expect(signInStates(h.events)).toEqual(['opened', 'verifying', 'reading-catalog', 'done']);
    expect(h.events.at(-1)).toMatchObject({ workspace: 'Fixture Co' });
    expect(h.windows).toHaveLength(1);
    expect(h.windows[0]!.loads).toEqual(['https://app.slack.com/']);
    // The window (and with it the in-memory session) is closed by Brief once the session is read.
    expect(h.windows[0]!.closedByBrief).toBe(true);
    expect(existsSync(credentialFile(DEFAULT_KEY))).toBe(true);
    // The auth test ran in a throwaway directory that is gone; only the account's store remains.
    expect(h.helperCalls.map((c) => c.args[1])).toEqual(['auth-test', 'boot', 'counts', 'suggest']);
    expect(readdirSync(h.storesRoot)).toEqual([slackAccount(h.db, slackAccounts(h.db)[0]!.id)!.store_id]);
    // No history before the picker is saved.
    expect(h.count('SELECT count(*) n FROM slack_messages')).toBe(0);
    expect(h.rows()).toEqual([[DEFAULT_KEY, 'importing', 'Choose which conversations to import.']]);
  });

  // Value: protects=the sign-in dialog sees the catalog read as it happens, with counts that only rise, and still ends done when the suggestion search fails (show-import-progress D7); fails_when=main stops forwarding catalog progress, a count drops, or a failed suggest search ends the sign-in failed; why_new=reading-catalog carried no progress; seam=in-process slacrawl fake
  it('reading-catalog events carry rising counts, then done', async () => {
    const h = harness();
    await h.source.module.connect({});
    const states = h.events.map((e) => e.state);
    expect(states.slice(0, 3)).toEqual(['opened', 'verifying', 'reading-catalog']);
    expect(states.at(-1)).toBe('done');
    expect(states.slice(2, -1).every((st) => st === 'reading-catalog')).toBe(true);
    const catalogs = h.events.filter((e) => e.catalog).map((e) => e.catalog!);
    expect(catalogs.length).toBeGreaterThan(0);
    for (const key of ['channels', 'directMessages', 'unread', 'suggested'] as const) {
      const seen = catalogs.map((c) => c[key]).filter((n): n is number => n !== undefined);
      expect(seen).toEqual([...seen].sort((a, b) => a - b));
    }
    const last = catalogs.at(-1)!;
    expect(last).toMatchObject({ phase: 'done', suggested: 4 });
    expect(last.channels).toBeGreaterThan(0);
    expect(last.directMessages).toBeGreaterThan(0);
    expect(last.suggestReachedAt).toBeTypeOf('number');
    expect(h.events.find((e) => e.state === 'reading-catalog')).toMatchObject({ workspace: 'Fixture Co' });
  });

  it('a failed suggest step reaches the dialog as suggestFailed and the sign-in still ends done', async () => {
    const h = harness();
    h.env.SLACRAWL_STUB_SUGGEST = 'fail';
    await h.source.module.connect({});
    expect(h.events.at(-1)?.state).toBe('done');
    expect(h.events.filter((e) => e.catalog).at(-1)?.catalog).toMatchObject({ suggestFailed: 'failed' });
    expect(h.count('SELECT count(*) n FROM slack_messages')).toBe(0);
  });

  it('a conversations read that fails reaches the dialog as that step failed, with its reason', async () => {
    const h = harness();
    h.env.SLACRAWL_STUB_BOOT = 'offline';
    await h.source.module.connect({});
    expect(h.events.at(-1)?.state).toBe('done');
    expect(h.events.filter((e) => e.catalog).at(-1)?.catalog).toMatchObject({
      readFailed: { phase: 'catalog', reason: 'offline' },
    });
  });

  it('an older helper that reports no counts still moves the steps on each read', async () => {
    const h = harness();
    h.env.SLACRAWL_STUB_NO_PROGRESS = '1';
    await h.source.module.connect({});
    const catalogs = h.events.filter((e) => e.catalog).map((e) => e.catalog!);
    expect([...new Set(catalogs.map((c) => c.phase))]).toEqual(['catalog', 'counts', 'done']);
    for (const c of catalogs)
      expect([c.channels, c.directMessages, c.unread, c.suggested]).toEqual([
        undefined,
        undefined,
        undefined,
        undefined,
      ]);
  });

  it('cancel during the catalog read ends cancelled as today', async () => {
    const h = harness();
    h.env.SLACRAWL_STUB_SUGGEST = 'hang';
    const pending = h.source.module.connect({});
    for (let i = 0; i < 200 && !h.events.some((e) => e.state === 'reading-catalog'); i++)
      await new Promise((r) => setTimeout(r, 5));
    h.source.module.cancel?.();
    await pending;
    expect(h.events.at(-1)?.state).not.toBe('failed');
    expect(h.count('SELECT count(*) n FROM slack_messages')).toBe(0);
  });

  it('a sign-in the user closes, or Cancel, creates and stores nothing', async () => {
    const h = harness();
    h.behaviour.next = 'user-closes';
    await h.source.module.connect({});
    expect(signInStates(h.events)).toEqual(['opened', 'cancelled']);
    h.behaviour.next = 'wait';
    const pending = h.source.module.connect({});
    for (let i = 0; i < 50 && h.windows.length < 2; i++) await new Promise((r) => setTimeout(r, 2));
    h.source.module.cancel?.();
    await pending;
    expect(h.windows[1]!.closedByBrief).toBe(true);
    expect(signInStates(h.events)).toEqual(['opened', 'cancelled', 'opened', 'cancelled']);
    expect(slackAccounts(h.db)).toEqual([]);
    expect(existsSync(join(stateDir, 'slack-accounts')) ? readdirSync(join(stateDir, 'slack-accounts')) : []).toEqual(
      [],
    );
    expect(existsSync(h.storesRoot) ? readdirSync(h.storesRoot) : []).toEqual([]);
    expect(h.helperCalls).toEqual([]);
  });

  it('Sign in again as another user is refused and leaves the account, its credential, store and records unchanged', async () => {
    const h = harness();
    const accountId = await connected(h);
    const before = {
      credential: readFileSync(credentialFile(DEFAULT_KEY)),
      store: readdirSync(h.storesRoot),
      messages: h.count('SELECT count(*) n FROM slack_messages'),
      generation: getSourceConnection(h.db, accountId).generation,
    };
    expect(before.messages).toBeGreaterThan(0);
    h.env.SLACRAWL_STUB_SCENARIO = 'wrong-user';
    h.behaviour.session = { token: 'xoxc-fixture-OTHERUSER', cookie: 'xoxd-OTHERUSER' };
    await h.source.module.connect({ accountKey: DEFAULT_KEY });
    expect(h.events.at(-1)).toMatchObject({
      state: 'failed',
      error: 'wrong-account',
      expected: { workspace: 'Fixture Co', user: 'fixture-work@example.com' },
    });
    expect(readFileSync(credentialFile(DEFAULT_KEY)).equals(before.credential)).toBe(true);
    expect(readFileSync(credentialFile(DEFAULT_KEY), 'utf8')).not.toContain('OTHERUSER');
    expect(readdirSync(h.storesRoot)).toEqual(before.store);
    expect(h.count('SELECT count(*) n FROM slack_messages')).toBe(before.messages);
    expect(slackAccounts(h.db)).toHaveLength(1);
    expect(getSourceConnection(h.db, accountId)).toMatchObject({ enabled: 1, generation: before.generation });
    expect(h.windows.at(-1)!.closedByBrief).toBe(true);
  });

  it('the fake sign-in (BRIEF_SLACK_FIXTURE) skips the window and honors wrong-user on Sign in again', async () => {
    installDevFixtures(createDevFixtures({ BRIEF_SLACK_FIXTURE: '1' }));
    const h = harness();
    await h.source.module.connect({});
    expect(h.openWindow).not.toHaveBeenCalled();
    expect(h.events.at(-1)).toMatchObject({ state: 'done', workspace: 'Fixture Co' });
    h.env.SLACRAWL_STUB_SCENARIO = 'wrong-user';
    await h.source.module.connect({ accountKey: DEFAULT_KEY });
    expect(h.events.at(-1)).toMatchObject({ state: 'failed', error: 'wrong-account' });
    expect(h.openWindow).not.toHaveBeenCalled();
  });

  // Value: protects=a sign-in whose session Slack accepted but whose credential secure storage cannot encrypt (Keychain locked, safeStorage failing) says secure storage is unavailable and enables nothing; fails_when=a rejecting cipher reaches signInError as a plain Error and reads as 'verify-failed' ("Slack did not accept the session"); why_new=pass-3 review finding on add-slack-source (only a missing cipher mapped to encryption-unavailable); seam=the cipher (h.cipher.current)
  it('a credential that cannot be saved enables nothing: no account, no store row or directory', async () => {
    const h = harness();
    h.cipher.current = {
      encrypt: async () => {
        throw new Error('keychain locked');
      },
      decrypt: async () => '',
    };
    await h.source.module.connect({});
    expect(h.events.at(-1)).toMatchObject({ state: 'failed', error: 'encryption-unavailable' });
    h.cipher.current = null;
    await h.source.module.connect({});
    expect(h.events.at(-1)).toMatchObject({ state: 'failed', error: 'encryption-unavailable' });
    expect(slackAccounts(h.db)).toEqual([]);
    expect(h.count('SELECT count(*) n FROM slack_accounts')).toBe(0);
    expect(existsSync(h.storesRoot) ? readdirSync(h.storesRoot) : []).toEqual([]);
    expect(existsSync(credentialFile(DEFAULT_KEY))).toBe(false);
    expect(h.rows()).toEqual([]);
  });

  it("a sign-in refused while the account's deletion is pending leaves the earlier credential in place", async () => {
    const h = harness();
    const accountId = await connected(h);
    const before = readFileSync(credentialFile(DEFAULT_KEY));
    // Delete accepted (account disabled, deleting) but not yet run: enabling is refused.
    acceptSourceRetention(h.db, ['slack'], 'delete', accountId);
    h.behaviour.session = { token: 'xoxc-fixture-NEWSESSION', cookie: 'xoxd-NEWSESSION' };
    await h.source.module.connect({});
    expect(h.events.at(-1)).toMatchObject({ state: 'failed', error: 'cleanup-pending' });
    expect(readFileSync(credentialFile(DEFAULT_KEY)).equals(before)).toBe(true);
    expect(getSourceConnection(h.db, accountId)).toMatchObject({ enabled: 0, phase: 'deleting' });
  });

  it('a Disconnect landing while the credential is being written wins: nothing is re-enabled or restored, and the release completes', async () => {
    const h = harness();
    const accountId = await connected(h);
    const storeId = slackAccount(h.db, accountId)!.store_id;
    // A slow secure storage: encryption waits until the test lets it go.
    let entered = false;
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    h.cipher.current = {
      encrypt: async (t) => {
        entered = true;
        await gate;
        return Buffer.from(t, 'utf8');
      },
      decrypt: async (b) => b.toString('utf8'),
    };
    h.behaviour.session = { token: 'xoxc-fixture-LATESESSION', cookie: 'xoxd-LATESESSION' };
    // 1. Keep-Disconnect runs to the end during the write.
    const signing = h.source.module.connect({ accountKey: DEFAULT_KEY });
    for (let i = 0; i < 200 && !entered; i++) await new Promise((r) => setTimeout(r, 2));
    expect(entered).toBe(true);
    expect(await disconnectSource(h.db, 'slack', 'keep', ports(h), accountId)).toEqual({ cleanup: 'complete' });
    expect(existsSync(credentialFile(DEFAULT_KEY))).toBe(false);
    release();
    await signing;
    expect(h.events.at(-1)).toMatchObject({ state: 'cancelled' });
    expect(getSourceConnection(h.db, accountId).enabled).toBe(0);
    expect(existsSync(join(stateDir, 'slack-accounts')) ? readdirSync(join(stateDir, 'slack-accounts')) : []).toEqual(
      [],
    );
    expect(existsSync(join(h.storesRoot, storeId))).toBe(false);
    expect(slackAccount(h.db, accountId)).toBeUndefined();
  });

  it('a Disconnect accepted while the credential is being written keeps the earlier file for its release, which then completes', async () => {
    const h = harness();
    const accountId = await connected(h);
    const original = readFileSync(credentialFile(DEFAULT_KEY));
    let entered = false;
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    h.cipher.current = {
      encrypt: async (t) => {
        entered = true;
        await gate;
        return Buffer.from(t, 'utf8');
      },
      decrypt: async (b) => b.toString('utf8'),
    };
    h.behaviour.session = { token: 'xoxc-fixture-LATESESSION', cookie: 'xoxd-LATESESSION' };
    const signing = h.source.module.connect({ accountKey: DEFAULT_KEY });
    for (let i = 0; i < 200 && !entered; i++) await new Promise((r) => setTimeout(r, 2));
    const operation = acceptSourceRetention(h.db, ['slack'], 'keep', accountId);
    release();
    await signing;
    expect(h.events.at(-1)).toMatchObject({ state: 'failed', error: 'cleanup-pending' });
    // Neither replaced nor restored: the file the release will sign out with is the one it had.
    expect(readFileSync(credentialFile(DEFAULT_KEY)).equals(original)).toBe(true);
    expect(getSourceConnection(h.db, accountId).enabled).toBe(0);
    expect(await retrySourceRetention(h.db, operation, ports(h))).toEqual({ cleanup: 'complete' });
    expect(h.helperCalls.filter((c) => c.args[1] === 'auth-signout').map((c) => c.env.SLACK_TOKEN)).toEqual([
      JSON.parse(original.toString('utf8')).token,
    ]);
    expect(existsSync(join(stateDir, 'slack-accounts')) ? readdirSync(join(stateDir, 'slack-accounts')) : []).toEqual(
      [],
    );
  });

  it('no token or cookie reaches a log line, a sign-in event, a status row, the picker or the database', async () => {
    const lines: unknown[][] = [];
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        lines.push(args);
      });
    const h = harness();
    // A catalog read Slack refuses (logged), a refused sign-in, an offline one, then a working one.
    h.env.SLACRAWL_STUB_SCENARIO = 'invalid-auth';
    await h.source.module.connect({});
    h.env.SLACRAWL_STUB_SCENARIO = 'offline';
    await h.source.module.connect({ accountKey: DEFAULT_KEY });
    delete h.env.SLACRAWL_STUB_SCENARIO;
    const accountId = await connected(h);
    h.env.SLACRAWL_STUB_SCENARIO = 'invalid-auth';
    await h.source.module.runScheduled!(accountId, getSourceConnection(h.db, accountId).generation, 'k');
    h.env.SLACRAWL_STUB_SCENARIO = 'offline';
    await disconnectSource(h.db, 'slack', 'keep', ports(h), accountId);
    expect(lines.length).toBeGreaterThan(0);
    const seen = JSON.stringify({
      lines: lines.map((l) => l.map(String)),
      events: h.events,
      rows: h.source.module.statusExtras?.(),
      picker: h.source.picker(accountId),
      ops: retentionOperations(h.db),
    });
    const database = Buffer.from(h.db.serialize());
    for (const part of SECRET_PARTS) {
      expect(seen).not.toContain(part);
      expect(database.includes(part)).toBe(false);
    }
    // The helper got the session only through its environment, never its arguments.
    expect(h.helperCalls.some((c) => c.env.SLACK_TOKEN?.includes('SECRETTOKEN'))).toBe(true);
    expect(h.helperCalls.some((c) => c.args.join(' ').includes('SECRET'))).toBe(false);
  });
});

describe('Slack checks in main', () => {
  it('saves the picker before the first walk and a scheduled check reads counts before any new walk', async () => {
    const h = harness();
    await h.source.module.connect({});
    const accountId = h.events.find((e) => e.state === 'done')!.accountId!;
    const generation = getSourceConnection(h.db, accountId).generation;
    const before = h.helperCalls.length;
    expect(await h.source.module.runScheduled!(accountId, generation, 'k')).toEqual({ state: 'completed' });
    expect(h.helperCalls).toHaveLength(before);
    h.source.setSelection(accountId, [{ conversationId: C.dm, selected: true }]);
    await h.idle();
    expect(h.helperCalls.slice(before).map((c) => c.args[1])).toContain('sync');
    expect(h.count('SELECT count(*) n FROM slack_messages')).toBeGreaterThan(0);
    const next = h.helperCalls.length;
    expect(await h.source.module.runScheduled!(accountId, generation, 'k')).toEqual({ state: 'completed' });
    expect(h.helperCalls[next]?.args[1]).toBe('counts');
    expect(h.count('SELECT count(*) n FROM slack_messages')).toBeGreaterThan(0);
  });

  it("Slack's pause is no failure: the scheduler plans the next check when it ends and counts nothing", async () => {
    const h = harness();
    const accountId = await connected(h);
    const generation = getSourceConnection(h.db, accountId).generation;
    // A newly selected channel the next walk must read, then Slack rate-limits it.
    setSlackSelection(h.db, accountId, [{ conversationId: C.design, selected: true }], NOW);
    h.env.SLACRAWL_STUB_SCENARIO = 'rate-paused';
    const result = await h.source.module.runScheduled!(accountId, generation, 'k');
    const until = slackAccount(h.db, accountId)!.paused_until!;
    expect(until).toBeGreaterThan(NOW);
    expect(result).toEqual({ state: 'deferred', notBefore: until });
    // While paused, a check spawns nothing and still is no failure.
    const calls = h.helperCalls.length;
    expect(await h.source.module.runScheduled!(accountId, generation, 'k')).toEqual({
      state: 'deferred',
      notBefore: until,
    });
    expect(h.helperCalls).toHaveLength(calls);
    expect(h.rows()[0]?.[1]).toBe('interrupted');

    // The scheduler, fed that result: the next check at the pause's end, no failure counted.
    const clock: SyncClock = { now: () => NOW, random: () => 0.5, setTimeout: () => 0, clearTimeout: () => undefined };
    const due: SyncDue[] = [
      {
        accountId,
        executionKey: 'k',
        lane: 'slack',
        generation,
        nextEligibleAt: NOW,
        failureCount: 0,
        cadenceMs: 60_000,
        blockedReason: null,
      },
    ];
    const settled: Array<{ result: SyncRunResult; next: number }> = [];
    const scheduler = new SourceSyncScheduler(clock, {
      due: () => due,
      attempt: () => true,
      run: () => h.source.module.runScheduled!(accountId, generation, 'k'),
      settle: (_k, r, next) => {
        settled.push({ result: r, next });
        due[0]!.nextEligibleAt = next;
        if (r.state === 'failed') due[0]!.failureCount++;
      },
    });
    scheduler.start();
    for (let i = 0; i < 100 && !settled.length; i++) await new Promise((r) => setTimeout(r, 5));
    scheduler.stop();
    expect(settled[0]?.next).toBe(until);
    expect(due[0]!.failureCount).toBe(0);
  });
});

// Value: protects=a scheduled check maps a lost session, a missing credential and an offline Slack to the outcomes the scheduler records (blocked reconnect-required with its code, or a slack-offline failure), and asks Slack nothing once the session is known lost; fails_when=runScheduled's guards or error mapping change; why_new=runScheduled's blocked and failed paths had no assertions; seam=none
describe('Slack scheduled checks: lost, missing and offline sessions', () => {
  it('Slack refusing the session blocks the check for reconnect, and the next check asks Slack nothing', async () => {
    const h = harness();
    const accountId = await connected(h);
    const generation = getSourceConnection(h.db, accountId).generation;
    h.env.SLACRAWL_STUB_SCENARIO = 'invalid-auth';
    expect(await h.source.module.runScheduled!(accountId, generation, 'k')).toEqual({
      state: 'blocked',
      reason: 'reconnect-required',
      errorCode: 'slack-invalid-auth',
    });
    expect(slackAccount(h.db, accountId)!.session_lost_at).not.toBeNull();
    const calls = h.helperCalls.length;
    delete h.env.SLACRAWL_STUB_SCENARIO;
    expect(await h.source.module.runScheduled!(accountId, generation, 'k')).toEqual({
      state: 'blocked',
      reason: 'reconnect-required',
      errorCode: 'slack-invalid-auth',
    });
    expect(h.helperCalls).toHaveLength(calls);
    expect(h.rows()[0]?.[1]).toBe('reconnect-needed');
  });

  // Value: protects=a workspace whose credential secure storage will not decrypt is blocked for Sign in again (scheduler reason reconnect-required, its own code), its row asks to Sign in again with the secure-storage text (not Slack's), and later checks neither ask secure storage again nor run the helper; fails_when=the check returns failed (retried with backoff forever), the row stays importing/connected with no Sign in again, the row says Slack ended the session, or each check calls the cipher again; why_new=5f1584cb review (an unreadable session retried forever and Settings offered no Sign in again); seam=the cipher (h.cipher.current)
  it('a credential secure storage will not decrypt blocks the check for Sign in again, once, without asking again', async () => {
    const h = harness();
    const accountId = await connected(h);
    const generation = getSourceConnection(h.db, accountId).generation;
    const decrypts = unreadableCipher(h);
    const calls = h.helperCalls.length;
    const blocked = { state: 'blocked', reason: 'reconnect-required', errorCode: 'slack-session-unreadable' };
    expect(await h.source.module.runScheduled!(accountId, generation, 'k')).toEqual(blocked);
    expect(decrypts.count).toBe(1);
    expect(h.rows()).toEqual([[DEFAULT_KEY, 'reconnect-needed', SLACK_SESSION_UNREADABLE]]);
    // Not Slack's verdict: the database does not say Slack ended the session.
    expect(slackAccount(h.db, accountId)!.session_lost_at).toBeNull();
    expect(await h.source.module.runScheduled!(accountId, generation, 'k')).toEqual(blocked);
    h.source.refreshPicker(accountId, 'catalog');
    await h.idle();
    expect(decrypts.count).toBe(1);
    expect(h.helperCalls).toHaveLength(calls);
    expect(blockedReasonFor('slack-session-unreadable')).toBe('reconnect-required');
    expect(slackFailure({ code: 'slack-session-unreadable' })).toBe(SLACK_SESSION_UNREADABLE);
  });

  // Value: protects=Sign in again after an unreadable credential writes a fresh one, keeps the store and the records, returns the row to normal and lets the next scheduled check read the session; fails_when=the unreadable mark survives a successful sign-in (row stays reconnect-needed, checks stay blocked) or Sign in again replaces the store; why_new=5f1584cb review (the unreadable state had no way out but Sign in again); seam=the cipher (h.cipher.current)
  it('Sign in again after an unreadable credential writes a fresh one and the workspace imports again', async () => {
    const h = harness();
    const accountId = await connected(h);
    const generation = getSourceConnection(h.db, accountId).generation;
    const storeId = slackAccount(h.db, accountId)!.store_id;
    const messages = h.count('SELECT count(*) n FROM slack_messages WHERE account_id=?', accountId);
    const before = h.rows();
    unreadableCipher(h);
    expect(await h.source.module.runScheduled!(accountId, generation, 'k')).toMatchObject({
      state: 'blocked',
      errorCode: 'slack-session-unreadable',
    });
    h.cipher.current = identitySlackCipher;
    await h.source.module.connect({ accountKey: DEFAULT_KEY });
    await h.idle();
    expect(h.events.at(-1)).toMatchObject({ state: 'done', accountId });
    expect(h.rows()).toEqual(before);
    expect(slackAccount(h.db, accountId)!.store_id).toBe(storeId);
    expect(existsSync(join(h.storesRoot, storeId))).toBe(true);
    expect(h.count('SELECT count(*) n FROM slack_messages WHERE account_id=?', accountId)).toBeGreaterThanOrEqual(
      messages,
    );
    expect(await loadSlackCredential(stateDir, identitySlackCipher, DEFAULT_KEY)).toMatchObject({
      token: SECRET_SESSION.token,
    });
    const calls = h.helperCalls.length;
    expect(await h.source.module.runScheduled!(accountId, generation, 'k')).toMatchObject({
      state: expect.stringMatching(/^(completed|yielded)$/),
    });
    expect(h.helperCalls.length).toBeGreaterThan(calls);
  });

  // Value: protects=Disconnect of a workspace whose credential secure storage will not decrypt still deletes the credential file and the helper store, without asking secure storage again; fails_when=the release stops at the unreadable credential or skips the file or store; why_new=5f1584cb review (the unreadable mark now short-circuits credential reads); seam=the cipher (h.cipher.current)
  it('Disconnect of an unreadable workspace deletes the credential file and the store', async () => {
    const h = harness();
    const accountId = await connected(h);
    const storeId = slackAccount(h.db, accountId)!.store_id;
    const decrypts = unreadableCipher(h);
    await h.source.module.runScheduled!(accountId, getSourceConnection(h.db, accountId).generation, 'k');
    expect(await disconnectSource(h.db, 'slack', 'keep', ports(h), accountId)).toEqual({ cleanup: 'complete' });
    expect(decrypts.count).toBe(1);
    expect(existsSync(credentialFile(DEFAULT_KEY))).toBe(false);
    expect(existsSync(join(h.storesRoot, storeId))).toBe(false);
    expect(h.rows()).toEqual([[DEFAULT_KEY, 'disconnected-retained', SLACK_SIGNOUT_UNREADABLE]]);
  });

  // Value: protects=Disconnect of a workspace whose saved session secure storage will not open says Brief could not read its session (Slack never asked), not that Slack could not be reached, also when the refusal comes at the release itself (a later launch), runs no helper, and a pasted session this launch signed in is still said to be left signed in; fails_when=an unreadable credential reads as an unreachable Slack (SLACK_SIGNOUT_UNCONFIRMED) or a pasted one loses its left-signed-in text; why_new=d0dfce8b review (unreadable Disconnect said Slack could not be reached though Slack was never contacted); seam=the cipher (h.cipher.current)
  it('Disconnect of an unreadable workspace says Brief could not read its session, not that Slack was unreachable', async () => {
    const h = harness();
    const accountId = await connected(h);
    // A later launch whose secure storage refuses the credential, first asked at Disconnect.
    unreadableCipher(h);
    const source = createSlackSource(h.ctx, {
      sendSignIn: () => undefined,
      openWindow: h.openWindow,
      cipher: () => h.cipher.current,
      resolveProxy: async () => undefined,
      storesRoot: () => h.storesRoot,
      binaryPath: () => '/fake/slacrawl',
      now: () => NOW,
    });
    const calls = h.helperCalls.length;
    expect(
      await disconnectSource(
        h.db,
        'slack',
        'keep',
        { ...ports(h), release: (_s, mode, replay, scope) => source.module.retention.release(mode, replay, scope) },
        accountId,
      ),
    ).toEqual({ cleanup: 'complete' });
    expect(h.helperCalls).toHaveLength(calls);
    const rows = (source.module.statusExtras?.()?.accounts ?? []).map((r) => [r.key, r.state, r.message ?? null]);
    expect(rows).toEqual([[DEFAULT_KEY, 'disconnected-retained', SLACK_SIGNOUT_UNREADABLE]]);

    // A pasted session signed in this launch, then unreadable: the browser's session is left signed in, as always.
    const p = harness();
    await p.source.module.connect({ slackSession: { ...SECRET_SESSION } });
    const pasted = p.events.find((e) => e.state === 'done')!.accountId!;
    p.source.setSelection(pasted, [{ conversationId: C.dm, selected: true }]);
    await p.idle();
    unreadableCipher(p);
    await p.source.module.runScheduled!(pasted, getSourceConnection(p.db, pasted).generation, 'k');
    expect(await disconnectSource(p.db, 'slack', 'keep', ports(p), pasted)).toEqual({ cleanup: 'complete' });
    expect(p.rows()).toEqual([[DEFAULT_KEY, 'disconnected-retained', SLACK_SESSION_LEFT_SIGNED_IN]]);
  });

  /** The scheduler's database port over a module that main may replace (a relaunch), as sourceSyncRuntime composes it. */
  function schedulerPort(h: SlackHarness, current: { source: ReturnType<typeof createSlackSource> }) {
    return sourceSyncPort(h.db, {
      executionKey: (_s, id) => `slack:${id}`,
      run: (k) => current.source.module.runScheduled!(k.accountId, k.generation, k.executionKey),
    });
  }
  /** A relaunch: a new module over the same database, stores and credential, with no memory of the last launch. */
  function relaunch(h: SlackHarness): ReturnType<typeof createSlackSource> {
    return createSlackSource(h.ctx, {
      sendSignIn: () => undefined,
      openWindow: h.openWindow,
      cipher: () => h.cipher.current,
      resolveProxy: async () => undefined,
      storesRoot: () => h.storesRoot,
      binaryPath: () => '/fake/slacrawl',
      now: () => NOW,
    });
  }
  /** Boot's resume with Slack offline: the boot check decrypts the session, then fails; its result is recorded as main records it. */
  async function offlineBoot(h: SlackHarness, source: ReturnType<typeof createSlackSource>): Promise<void> {
    h.env.SLACRAWL_STUB_SCENARIO = 'offline';
    const from = h.backfill.mock.calls.length;
    await source.module.resume!(['slack']);
    await h.idle();
    const i = h.backfill.mock.calls.findIndex(
      (c, n) => n >= from && (c[0] as BackfillSpec & { step?: string }).step === 'check',
    );
    expect(i).toBeGreaterThanOrEqual(0);
    const result = await (h.backfill.mock.results[i]!.value as Promise<RunBackfillResult>);
    expect(result.accountOutcomes?.[0]).toMatchObject({ state: 'failed', errorCode: 'slack-offline' });
    recordExplicitSyncResult(h.db, h.backfill.mock.calls[i]![0] as BackfillSpec, result, NOW);
    delete h.env.SLACRAWL_STUB_SCENARIO;
  }

  // Value: protects=a check blocked because secure storage would not open the session (a persisted block the scheduler never re-evaluates) is due again once a later launch decrypts the session, even when that launch's boot check is offline, and the scheduler then runs the helper; fails_when=only a completed or yielded boot check lifts the block (the workspace stays blocked all session while its row shows connected); why_new=d0dfce8b review (the unreadable mark is per process, the block is persisted); seam=none
  it('a block for an unreadable session is lifted when a later launch decrypts it, even with that boot check offline', async () => {
    const h = harness();
    const accountId = await connected(h);
    const generation = getSourceConnection(h.db, accountId).generation;
    const current = { source: h.source };
    const port = schedulerPort(h, current);
    const key = { accountId, executionKey: `slack:${accountId}`, lane: 'slack' as const, generation };
    expect(port.due().find((d) => d.accountId === accountId)?.blockedReason).toBeNull();
    unreadableCipher(h);
    port.settle(key, await h.source.module.runScheduled!(accountId, generation, key.executionKey), NOW, NOW);
    expect(port.due().find((d) => d.accountId === accountId)?.blockedReason).toBe('reconnect-required');

    h.cipher.current = identitySlackCipher;
    current.source = relaunch(h);
    await offlineBoot(h, current.source);
    expect(listSourceSyncHealth(h.db).find((r) => r.account_id === accountId)).toMatchObject({
      blocked_reason: null,
      error_code: null,
      next_eligible_at: 0,
    });

    // The scheduler, over the real port, dispatches the next check and it runs the helper.
    const calls = h.helperCalls.length;
    const settled: SyncRunResult[] = [];
    const clock: SyncClock = { now: () => NOW, random: () => 0.5, setTimeout: () => 0, clearTimeout: () => undefined };
    const scheduler = new SourceSyncScheduler(clock, {
      ...port,
      settle: (k, r, next, at) => {
        settled.push(r);
        port.settle(k, r, next, at);
      },
    });
    scheduler.start();
    for (let i = 0; i < 200 && !settled.length; i++) await new Promise((r) => setTimeout(r, 5));
    scheduler.stop();
    await h.idle();
    expect(settled[0]?.state).toMatch(/^(completed|yielded)$/);
    expect(h.helperCalls.length).toBeGreaterThan(calls);
  });

  // Value: protects=a decrypted session lifts only the unreadable-session block: a block for a session Slack refused or a drifted store stays until its own cause is gone; fails_when=clearing a block ignores its error code (any blocked Slack workspace would be checked again on every launch); why_new=d0dfce8b review (the lift added for unreadable sessions must stay narrow); seam=none
  it('a decrypted session leaves any other block in place', async () => {
    for (const block of [
      { reason: 'reconnect-required', errorCode: 'slack-invalid-auth' },
      { reason: 'unavailable', errorCode: 'slack-schema-drift' },
    ] as const) {
      const h = harness();
      const accountId = await connected(h);
      const generation = getSourceConnection(h.db, accountId).generation;
      initializeSourceSyncSchedule(h.db);
      expect(recordSourceSyncOutcome(h.db, accountId, generation, { state: 'blocked', ...block })).toBe(true);
      await offlineBoot(h, relaunch(h));
      expect(listSourceSyncHealth(h.db).find((r) => r.account_id === accountId)).toMatchObject({
        blocked_reason: block.reason,
        error_code: block.errorCode,
      });
    }
  });

  it('a workspace whose credential is gone is blocked for reconnect without running the helper', async () => {
    const h = harness();
    const accountId = await connected(h);
    rmSync(credentialFile(DEFAULT_KEY));
    const calls = h.helperCalls.length;
    expect(
      await h.source.module.runScheduled!(accountId, getSourceConnection(h.db, accountId).generation, 'k'),
    ).toEqual({ state: 'blocked', reason: 'reconnect-required', errorCode: 'slack-session-missing' });
    expect(h.helperCalls).toHaveLength(calls);
  });

  it('Slack out of reach fails the check with slack-offline, to be retried with backoff', async () => {
    const h = harness();
    const accountId = await connected(h);
    setSlackSelection(h.db, accountId, [{ conversationId: C.design, selected: true }], NOW);
    h.env.SLACRAWL_STUB_SCENARIO = 'offline';
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const failure = await h.source.module.runScheduled!(
      accountId,
      getSourceConnection(h.db, accountId).generation,
      'k',
    ).then(
      () => null,
      (e: unknown) => e,
    );
    expect(failure).not.toBeNull();
    expect(safeSyncError(failure).code).toBe('slack-offline');
    expect(slackAccount(h.db, accountId)!.session_lost_at).toBeNull();
    // The pause sentence names the pause the driver applies.
    expect(slackFailure({ code: 'slack-rate-paused' })).toContain(`${SLACK_PAUSE_MS / 60_000} minutes`);
  });
});

// Value: protects=Settings' Slack rows take their count from the retrieval worker's facts (a missing fact is an error, never a count on main) and say whether Disconnect signs the session out; fails_when=the row falls back to a main-thread count for a failed Settings read, or signsOut ignores the session's origin; why_new=the Slack rows used facts?.records ?? a count on main and exposed no origin; seam=none
describe('Slack account rows in Settings', () => {
  it('counts from the facts when Settings passes them, refuses a missing fact, and counts on main only without facts', async () => {
    const h = harness();
    const accountId = await connected(h);
    const messages = h.count('SELECT count(*) n FROM slack_messages WHERE account_id=?', accountId);
    expect(messages).toBeGreaterThan(0);
    expect(h.source.accountRows()[0]?.count).toBe(messages);
    expect(h.source.accountRows({ [accountId]: { records: 7, liveRecords: 7, generation: 1 } })[0]?.count).toBe(7);
    expect(() => h.source.accountRows({})).toThrow('source-status-unavailable');
  });

  it('says a window session is signed out at Disconnect and a pasted one is not, also after a restart', async () => {
    const h = harness();
    const accountId = await connected(h);
    expect(h.source.accountRows()[0]?.slack?.signsOut).toBe(true);
    h.events.length = 0;
    await h.source.module.connect({ accountKey: DEFAULT_KEY, slackSession: { ...SECRET_SESSION } });
    expect(h.source.accountRows()[0]?.slack?.signsOut).toBe(false);
    // A new launch knows only the credential: not known on the first read, then read from it (never the session itself).
    const source = createSlackSource(h.ctx, {
      sendSignIn: () => undefined,
      openWindow: h.openWindow,
      cipher: () => h.cipher.current,
      resolveProxy: async () => undefined,
      storesRoot: () => h.storesRoot,
      binaryPath: () => '/fake/slacrawl',
      now: () => NOW,
    });
    expect(source.accountRows()[0]?.slack?.signsOut).toBeNull();
    for (let i = 0; i < 100 && source.accountRows()[0]?.slack?.signsOut === null; i++)
      await new Promise((r) => setTimeout(r, 2));
    expect(source.accountRows()[0]?.slack?.signsOut).toBe(false);
    expect(JSON.stringify(source.accountRows())).not.toContain('SECRET');
    // Disconnected: nothing to sign out.
    await disconnectSource(h.db, 'slack', 'keep', ports(h), accountId);
    expect(h.source.accountRows()[0]?.slack?.signsOut).toBeNull();
  });
});

describe('Slack downloads and the pause', () => {
  it('a message opened while Slack has the workspace paused downloads nothing; the first check after the pause downloads it', async () => {
    const h = harness();
    const accountId = await connected(h);
    const generation = getSourceConnection(h.db, accountId).generation;
    setSlackSelection(h.db, accountId, [{ conversationId: C.design, selected: true }], NOW);
    await h.source.module.runScheduled!(accountId, generation, 'k');
    await h.idle();
    const mock = h.db
      .prepare(
        "SELECT d.attachment_id id FROM slack_attachment_downloads d JOIN slack_attachments a ON a.id=d.attachment_id WHERE a.attachment_key='F1MOCK'",
      )
      .pluck()
      .get() as string;
    const state = (): string =>
      h.db.prepare('SELECT state FROM slack_attachment_downloads WHERE attachment_id=?').pluck().get(mock) as string;
    expect(state()).toBe('downloaded');
    // The user opens the message again after its copy went, while Slack has the workspace paused.
    h.db
      .prepare(
        "UPDATE slack_attachment_downloads SET state='pending',relative_path=NULL,byte_count=NULL,digest=NULL,requested_at=? WHERE attachment_id=?",
      )
      .run(NOW, mock);
    const until = NOW + 15 * 60_000;
    h.db.prepare('UPDATE slack_accounts SET paused_until=? WHERE account_id=?').run(until, accountId);
    const fetches = (): number => h.helperCalls.filter((c) => c.args[1] === 'files-fetch').length;
    const before = fetches();
    h.source.retryDownloads(accountId);
    await h.idle();
    expect(fetches()).toBe(before);
    expect(state()).toBe('pending');
    expect(await h.source.module.runScheduled!(accountId, generation, 'k')).toEqual({
      state: 'deferred',
      notBefore: until,
    });
    expect(fetches()).toBe(before);
    // The pause ends: the scheduler's check runs and the drain starts again.
    h.clock.now = until + 1;
    expect((await h.source.module.runScheduled!(accountId, generation, 'k')).state).toBe('completed');
    await h.idle();
    expect(fetches()).toBe(before + 1);
    expect(state()).toBe('downloaded');
  });
});

describe('Slack Disconnect (D121)', () => {
  it('keep, offline: disabled, credential and store gone, records retained, and the row says the session may remain', async () => {
    const h = harness();
    const accountId = await connected(h);
    const storeId = slackAccount(h.db, accountId)!.store_id;
    const messages = h.count('SELECT count(*) n FROM slack_messages');
    h.env.SLACRAWL_STUB_SCENARIO = 'offline';
    expect(await disconnectSource(h.db, 'slack', 'keep', ports(h), accountId)).toEqual({ cleanup: 'complete' });
    expect(h.helperCalls.at(-1)?.args[1]).toBe('auth-signout');
    expect(getSourceConnection(h.db, accountId).enabled).toBe(0);
    expect(existsSync(credentialFile(DEFAULT_KEY))).toBe(false);
    expect(existsSync(join(h.storesRoot, storeId))).toBe(false);
    expect(slackAccount(h.db, accountId)).toBeUndefined();
    expect(h.count('SELECT count(*) n FROM slack_messages')).toBe(messages);
    expect(retentionOperations(h.db)).toEqual([]);
    expect(h.rows()).toEqual([[DEFAULT_KEY, 'disconnected-retained', SLACK_SIGNOUT_UNCONFIRMED]]);
  });

  it('delete, offline: the same release, then records go and the operation completes', async () => {
    const h = harness();
    const accountId = await connected(h);
    h.env.SLACRAWL_STUB_SCENARIO = 'offline';
    expect(await disconnectSource(h.db, 'slack', 'delete', ports(h), accountId)).toEqual({ cleanup: 'complete' });
    expect(existsSync(credentialFile(DEFAULT_KEY))).toBe(false);
    expect(readdirSync(h.storesRoot)).toEqual([]);
    expect(h.count('SELECT count(*) n FROM slack_messages')).toBe(0);
    expect(h.count("SELECT count(*) n FROM source_records WHERE account_id=? AND state='live'", accountId)).toBe(0);
    expect(retentionOperations(h.db)).toEqual([]);
  });

  it('sign-out runs through the proxy Electron resolved, and a confirmed sign-out leaves no warning', async () => {
    const h = harness();
    h.proxy.current = 'http://proxy.corp.example:8080';
    const accountId = await connected(h);
    await disconnectSource(h.db, 'slack', 'keep', ports(h), accountId);
    const signout = h.helperCalls.find((c) => c.args[1] === 'auth-signout');
    expect(signout?.env.HTTPS_PROXY).toBe('http://proxy.corp.example:8080');
    expect(
      h.helperCalls
        .filter((c) => c.args[1] !== 'init-store')
        .every((c) => c.env.HTTPS_PROXY === 'http://proxy.corp.example:8080'),
    ).toBe(true);
    expect(h.rows()).toEqual([[DEFAULT_KEY, 'disconnected-retained', null]]);
  });

  it('a crash after the credential was forgotten replays at boot: the store goes, the choice stays keep; stray stores are removed', async () => {
    const first = harness();
    const accountId = await connected(first);
    const storeId = slackAccount(first.db, accountId)!.store_id;
    const messages = first.count('SELECT count(*) n FROM slack_messages');
    // The crashed launch accepted Disconnect (keep), quiesced and forgot the credential, then exited.
    acceptSourceRetention(first.db, ['slack'], 'keep', accountId);
    await first.source.module.retention.quiesce(accountId);
    rmSync(credentialFile(DEFAULT_KEY));
    expect(existsSync(join(first.storesRoot, storeId))).toBe(true);
    // An abandoned sign-in's scratch directory and a store no account holds.
    mkdirSync(join(first.storesRoot, '.signin-crashed'), { recursive: true });
    mkdirSync(join(first.storesRoot, 'unbound-store'), { recursive: true });
    // Next boot: a fresh module (no memory of the crashed launch) over the same database and stores.
    const source = createSlackSource(first.ctx, {
      sendSignIn: () => undefined,
      openWindow: first.openWindow,
      cipher: () => first.cipher.current,
      resolveProxy: async () => undefined,
      storesRoot: () => first.storesRoot,
      binaryPath: () => '/fake/slacrawl',
      now: () => NOW,
    });
    const calls = first.helperCalls.length;
    expect(
      await replaySourceRetention(first.db, {
        ...ports(first),
        release: (_s, mode, replay, scope) => source.module.retention.release(mode, replay, scope),
      }),
    ).toMatchObject({ slack: { cleanup: 'complete' } });
    // Nothing to sign out (no credential), so no helper ran.
    expect(first.helperCalls).toHaveLength(calls);
    expect(existsSync(join(first.storesRoot, storeId))).toBe(false);
    expect(retentionOperations(first.db)).toEqual([]);
    expect(getSourceConnection(first.db, accountId).enabled).toBe(0);
    expect(first.count('SELECT count(*) n FROM slack_messages')).toBe(messages);
    await source.module.afterReplay?.();
    expect(readdirSync(first.storesRoot)).toEqual([]);
  });

  it('boot removes credential files of no enabled workspace, keeping those a pending Disconnect still needs', async () => {
    const h = harness();
    const first = await connected(h);
    h.env.SLACRAWL_STUB_ACCOUNT = 'second';
    h.behaviour.team = FIXTURE_TEAMS.second.team;
    h.events.length = 0;
    const second = await connected(h);
    delete h.env.SLACRAWL_STUB_ACCOUNT;
    expect(second).not.toBe(first);
    // The second workspace's Disconnect is accepted but not yet run (its release needs the session).
    acceptSourceRetention(h.db, ['slack'], 'keep', second);
    // A sign-in that exited after its file was in place but before the workspace was enabled, and a half-written file.
    const orphanKey = 'slack:T0ORPHAN:U0ORPHAN';
    await saveSlackCredential(stateDir, identitySlackCipher, {
      accountKey: orphanKey,
      teamId: 'T0ORPHAN',
      userId: 'U0ORPHAN',
      ...SECRET_SESSION,
    });
    writeFileSync(`${credentialFile(DEFAULT_KEY)}.crashed.tmp`, 'partial');
    const calls = h.helperCalls.length;
    await h.source.module.afterReplay?.();
    expect(existsSync(credentialFile(orphanKey))).toBe(false);
    expect(existsSync(`${credentialFile(DEFAULT_KEY)}.crashed.tmp`)).toBe(false);
    expect(existsSync(credentialFile(DEFAULT_KEY))).toBe(true);
    expect(existsSync(credentialFile(SECOND_KEY))).toBe(true);
    // Removed without asking Slack: boot does not wait on the network.
    expect(h.helperCalls).toHaveLength(calls);
    expect(getSourceConnection(h.db, first).enabled).toBe(1);
  });

  // Value: protects=a boot sweep running while the user signs in never removes that sign-in's scratch store, half-written credential or the credential it then commits; fails_when=afterReplay sweeps .signin-* folders or .tmp files during a sign-in, or removes from a list taken before the commit; why_new=the sweep could delete a sign-in's files and fail it or leave an enabled workspace without its session; seam=none
  it('a boot sweep during a sign-in leaves its scratch store and half-written credential, and the credential it commits', async () => {
    const h = harness();
    let entered = false;
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    h.cipher.current = {
      encrypt: async (t) => {
        entered = true;
        await gate;
        return Buffer.from(t, 'utf8');
      },
      decrypt: async (b) => b.toString('utf8'),
    };
    const signing = h.source.module.connect({});
    for (let i = 0; i < 200 && !entered; i++) await new Promise((r) => setTimeout(r, 2));
    expect(entered).toBe(true);
    // What a sign-in has on disk mid-way, plus what an earlier launch left behind.
    mkdirSync(join(h.storesRoot, '.signin-in-flight'), { recursive: true });
    mkdirSync(join(stateDir, 'slack-accounts'), { recursive: true });
    const inFlight = `${credentialFile(DEFAULT_KEY)}.in-flight.tmp`;
    writeFileSync(inFlight, 'partial');
    mkdirSync(join(h.storesRoot, 'unbound-store'), { recursive: true });
    const orphanKey = 'slack:T0ORPHAN:U0ORPHAN';
    await saveSlackCredential(stateDir, identitySlackCipher, {
      accountKey: orphanKey,
      teamId: 'T0ORPHAN',
      userId: 'U0ORPHAN',
      ...SECRET_SESSION,
    });
    const sweep = h.source.module.afterReplay!();
    release();
    await sweep;
    expect(existsSync(join(h.storesRoot, '.signin-in-flight'))).toBe(true);
    expect(existsSync(inFlight)).toBe(true);
    expect(existsSync(join(h.storesRoot, 'unbound-store'))).toBe(false);
    expect(existsSync(credentialFile(orphanKey))).toBe(false);
    await signing;
    expect(h.events.at(-1)).toMatchObject({ state: 'done' });
    expect(existsSync(credentialFile(DEFAULT_KEY))).toBe(true);
    // A sweep with no sign-in running keeps the committed credential and the store, and removes what was left.
    await h.source.module.afterReplay!();
    expect(existsSync(credentialFile(DEFAULT_KEY))).toBe(true);
    expect(existsSync(join(h.storesRoot, '.signin-in-flight'))).toBe(false);
    expect(existsSync(inFlight)).toBe(false);
    expect(readdirSync(h.storesRoot)).toEqual([slackAccount(h.db, slackAccounts(h.db)[0]!.id)!.store_id]);
  });

  it('two workspaces: disconnecting one deletes only its data and leaves the other importing', async () => {
    const h = harness();
    const first = await connected(h);
    h.env.SLACRAWL_STUB_ACCOUNT = 'second';
    h.behaviour.team = FIXTURE_TEAMS.second.team;
    h.events.length = 0;
    const second = await connected(h);
    delete h.env.SLACRAWL_STUB_ACCOUNT;
    expect(second).not.toBe(first);
    const secondStore = slackAccount(h.db, second)!.store_id;
    const secondMessages = h.count('SELECT count(*) n FROM slack_messages WHERE account_id=?', second);
    expect(secondMessages).toBeGreaterThan(0);
    expect(await disconnectSource(h.db, 'slack', 'delete', ports(h), first)).toEqual({ cleanup: 'complete' });
    expect(existsSync(credentialFile(DEFAULT_KEY))).toBe(false);
    expect(existsSync(credentialFile(SECOND_KEY))).toBe(true);
    expect(readdirSync(h.storesRoot)).toEqual([secondStore]);
    expect(h.count('SELECT count(*) n FROM slack_messages WHERE account_id=?', second)).toBe(secondMessages);
    expect(getSourceConnection(h.db, second).enabled).toBe(1);
    h.env.SLACRAWL_STUB_ACCOUNT = 'second';
    expect(
      await h.source.module.runScheduled!(second, getSourceConnection(h.db, second).generation, 'k2'),
    ).toMatchObject({ state: 'completed' });
    expect(h.rows()).toEqual([
      [DEFAULT_KEY, 'disconnected-retained', null],
      [SECOND_KEY, 'connected', null],
    ]);
  });
});

describe('a pasted Slack session (D116)', () => {
  /** Sign in with the session pasted from the user's browser, then save the picker with the DM. */
  async function pasted(h: SlackHarness, o: { accountKey?: string } = {}): Promise<string> {
    await h.source.module.connect({
      signInId: 'paste-attempt-1',
      slackSession: { token: h.behaviour.session.token, cookie: `d=${h.behaviour.session.cookie}; d-s=1` },
      ...o,
    });
    const done = h.events.find((e) => e.state === 'done');
    if (!done?.accountId)
      throw new Error(`pasted sign-in did not finish: ${JSON.stringify(h.events.map((e) => [e.state, e.error]))}`);
    h.source.setSelection(done.accountId, [{ conversationId: C.dm, selected: true }]);
    await h.idle();
    return done.accountId;
  }

  it('signs in without the window: verified, saved with origin pasted, catalog read, the picker next', async () => {
    const h = harness();
    await h.source.module.connect({
      signInId: 'paste-attempt-1',
      slackSession: { token: SECRET_SESSION.token, cookie: `d=${SECRET_SESSION.cookie}; d-s=1` },
    });
    expect(h.openWindow).not.toHaveBeenCalled();
    expect(signInStates(h.events)).toEqual(['verifying', 'reading-catalog', 'done']);
    expect(h.helperCalls.map((c) => c.args[1])).toEqual(['auth-test', 'boot', 'counts', 'suggest']);
    // Normalized once in main: the helper and the credential hold the cookie's value only.
    expect(h.helperCalls[0]?.env.SLACK_COOKIE).toBe(SECRET_SESSION.cookie);
    await expect(loadSlackCredential(stateDir, identitySlackCipher, DEFAULT_KEY)).resolves.toMatchObject({
      origin: 'pasted',
      cookie: SECRET_SESSION.cookie,
    });
    expect(h.count('SELECT count(*) n FROM slack_messages')).toBe(0);
    expect(h.rows()).toEqual([[DEFAULT_KEY, 'importing', 'Choose which conversations to import.']]);
    // A pasted session that is not one is refused before anything runs.
    h.events.length = 0;
    await h.source.module.connect({
      signInId: 'paste-attempt-2',
      slackSession: { token: 'xoxp-1-2-3', cookie: SECRET_SESSION.cookie },
    });
    expect(h.events).toEqual([{ signInId: 'paste-attempt-2', state: 'failed', error: 'session-invalid' }]);
  });

  it("Sign in again with another user's pasted session is refused, the account unchanged", async () => {
    const h = harness();
    await pasted(h);
    const before = readFileSync(credentialFile(DEFAULT_KEY));
    h.env.SLACRAWL_STUB_SCENARIO = 'wrong-user';
    await h.source.module.connect({
      accountKey: DEFAULT_KEY,
      slackSession: { token: 'xoxc-fixture-OTHERUSER', cookie: 'xoxd-OTHERUSER' },
    });
    expect(h.events.at(-1)).toMatchObject({ state: 'failed', error: 'wrong-account' });
    expect(readFileSync(credentialFile(DEFAULT_KEY)).equals(before)).toBe(true);
  });

  it('Cancel while the credential is being written wins, pasted or through the window: nothing saved, enabled or left behind', async () => {
    const files = (): string[] =>
      existsSync(join(stateDir, 'slack-accounts')) ? readdirSync(join(stateDir, 'slack-accounts')) : [];
    for (const via of ['pasted', 'window'] as const) {
      const h = harness();
      let entered = false;
      let release!: () => void;
      const gate = new Promise<void>((r) => {
        release = r;
      });
      h.cipher.current = {
        encrypt: async (t) => {
          entered = true;
          await gate;
          return Buffer.from(t, 'utf8');
        },
        decrypt: async (b) => b.toString('utf8'),
      };
      const signing = h.source.module.connect(
        via === 'pasted'
          ? { signInId: 'cancel-attempt', slackSession: { ...SECRET_SESSION } }
          : { signInId: 'cancel-attempt' },
      );
      for (let i = 0; i < 200 && !entered; i++) await new Promise((r) => setTimeout(r, 2));
      expect(entered, via).toBe(true);
      h.source.module.cancel?.();
      release();
      await signing;
      expect(h.events.at(-1), via).toMatchObject({ signInId: 'cancel-attempt', state: 'cancelled' });
      expect(slackAccounts(h.db), via).toEqual([]);
      expect(h.count('SELECT count(*) n FROM slack_accounts'), via).toBe(0);
      expect(files(), via).toEqual([]);
      expect(existsSync(h.storesRoot) ? readdirSync(h.storesRoot) : [], via).toEqual([]);
      h.dispose();
      harnesses.splice(harnesses.indexOf(h), 1);
      rmSync(join(userData, 'connector-state'), { recursive: true, force: true });
    }
    // Sign in again cancelled the same way: the earlier credential and the account are untouched.
    const h = harness();
    const accountId = await connected(h);
    const before = {
      file: readFileSync(credentialFile(DEFAULT_KEY)),
      generation: getSourceConnection(h.db, accountId).generation,
    };
    let entered = false;
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    h.cipher.current = {
      encrypt: async (t) => {
        entered = true;
        await gate;
        return Buffer.from(t, 'utf8');
      },
      decrypt: async (b) => b.toString('utf8'),
    };
    const signing = h.source.module.connect({
      accountKey: DEFAULT_KEY,
      slackSession: { token: 'xoxc-fixture-NEWSESSION', cookie: 'xoxd-NEWSESSION' },
    });
    for (let i = 0; i < 200 && !entered; i++) await new Promise((r) => setTimeout(r, 2));
    h.source.module.cancel?.();
    release();
    await signing;
    expect(h.events.at(-1)).toMatchObject({ state: 'cancelled' });
    expect(readFileSync(credentialFile(DEFAULT_KEY)).equals(before.file)).toBe(true);
    expect(files()).toHaveLength(1);
    expect(getSourceConnection(h.db, accountId)).toMatchObject({ enabled: 1, generation: before.generation });
  });

  it("keep and delete Disconnect never sign a pasted session out, delete Brief's copy and say it was left signed in; a window session still signs out", async () => {
    const h = harness();
    const first = await pasted(h);
    const store = slackAccount(h.db, first)!.store_id;
    expect(await disconnectSource(h.db, 'slack', 'keep', ports(h), first)).toEqual({ cleanup: 'complete' });
    expect(h.helperCalls.some((c) => c.args[1] === 'auth-signout')).toBe(false);
    expect(existsSync(credentialFile(DEFAULT_KEY))).toBe(false);
    expect(existsSync(join(h.storesRoot, store))).toBe(false);
    expect(h.rows()).toEqual([[DEFAULT_KEY, 'disconnected-retained', SLACK_SESSION_LEFT_SIGNED_IN]]);
    // Delete: the same, and the records go.
    h.events.length = 0;
    await pasted(h, { accountKey: DEFAULT_KEY });
    expect(await disconnectSource(h.db, 'slack', 'delete', ports(h), first)).toEqual({ cleanup: 'complete' });
    expect(h.helperCalls.some((c) => c.args[1] === 'auth-signout')).toBe(false);
    expect(existsSync(credentialFile(DEFAULT_KEY))).toBe(false);
    expect(h.count('SELECT count(*) n FROM slack_messages')).toBe(0);
    // A workspace signed in through Brief's window is still signed out.
    h.env.SLACRAWL_STUB_ACCOUNT = 'second';
    h.behaviour.team = FIXTURE_TEAMS.second.team;
    h.events.length = 0;
    const second = await connected(h);
    await disconnectSource(h.db, 'slack', 'keep', ports(h), second);
    expect(h.helperCalls.filter((c) => c.args[1] === 'auth-signout')).toHaveLength(1);
    expect(h.rows().find((r) => r[0] === SECOND_KEY)).toEqual([SECOND_KEY, 'disconnected-retained', null]);
  });

  it('a window session signed in again by pasting becomes pasted, and the other way round', async () => {
    const h = harness();
    await connected(h);
    await expect(loadSlackCredential(stateDir, identitySlackCipher, DEFAULT_KEY)).resolves.toMatchObject({
      origin: 'window',
    });
    h.events.length = 0;
    await pasted(h, { accountKey: DEFAULT_KEY });
    await expect(loadSlackCredential(stateDir, identitySlackCipher, DEFAULT_KEY)).resolves.toMatchObject({
      origin: 'pasted',
    });
    h.events.length = 0;
    await h.source.module.connect({ accountKey: DEFAULT_KEY });
    await expect(loadSlackCredential(stateDir, identitySlackCipher, DEFAULT_KEY)).resolves.toMatchObject({
      origin: 'window',
    });
  });
});

describe('Slack picker and Free up space in main', () => {
  it("echoes the dialog's sign-in id on every event of that sign-in, a refusal included", async () => {
    const h = harness();
    await h.source.module.connect({ signInId: 'dialog-attempt-1' });
    expect(signInStates(h.events)).toEqual(['opened', 'verifying', 'reading-catalog', 'done']);
    expect(h.events.every((e) => e.signInId === 'dialog-attempt-1')).toBe(true);
    h.behaviour.next = 'wait';
    const pending = h.source.module.connect({ signInId: 'dialog-attempt-2' });
    for (let i = 0; i < 50 && h.windows.length < 2; i++) await new Promise((r) => setTimeout(r, 2));
    await h.source.module.connect({ signInId: 'dialog-attempt-3' });
    expect(h.events.at(-1)).toMatchObject({
      signInId: 'dialog-attempt-3',
      state: 'failed',
      error: 'already-signing-in',
    });
    h.source.module.cancel?.();
    await pending;
    expect(h.events.at(-1)).toMatchObject({ signInId: 'dialog-attempt-2', state: 'cancelled' });
  });

  it('a catalog never read is unavailable, not an empty workspace: saving is refused, and Try again reads it again', async () => {
    const h = harness();
    await h.source.module.connect({});
    const accountId = h.events.find((e) => e.state === 'done')!.accountId!;
    expect(h.source.picker(accountId)).toMatchObject({
      catalog: { state: 'ready', readAt: NOW, failedAt: null },
      suggestions: { state: 'ready', readAt: NOW },
    });
    // As after a catalog read that failed at sign-in.
    h.db
      .prepare('UPDATE slack_accounts SET catalog_read_at=NULL, catalog_failed_at=? WHERE account_id=?')
      .run(NOW, accountId);
    h.db.prepare('DELETE FROM slack_conversations WHERE account_id=?').run(accountId);
    expect(h.source.picker(accountId)).toMatchObject({
      rows: [],
      catalog: { state: 'unavailable', readAt: null, failedAt: NOW },
    });
    expect(() => h.source.setSelection(accountId, [])).toThrow(
      expect.objectContaining({ code: 'slack-catalog-unavailable' }),
    );
    const boots = (): number => h.helperCalls.filter((c) => c.args[1] === 'boot').length;
    const before = boots();
    // The failed attempt was a moment ago: Try again waits out the minute (SLACK_CATALOG_RETRY_MS).
    expect(h.source.refreshPicker(accountId, 'catalog').catalog.state).toBe('unavailable');
    h.clock.now += 59_000;
    h.source.refreshPicker(accountId, 'catalog');
    await h.idle();
    expect(boots()).toBe(before);
    h.clock.now += 1_000;
    expect(h.source.refreshPicker(accountId, 'catalog').catalog.state).toBe('loading');
    await h.idle();
    expect(boots()).toBe(before + 1);
    const after = h.source.picker(accountId);
    expect(after.catalog).toEqual({ state: 'ready', readAt: NOW + 60_000, failedAt: null });
    expect(after.rows.length).toBeGreaterThan(0);
    // Within 6 hours of a successful read it is never read again, even after a failure since.
    h.clock.now += 120_000;
    h.db
      .prepare('UPDATE slack_accounts SET catalog_failed_at=? WHERE account_id=?')
      .run(h.clock.now - 90_000, accountId);
    expect(h.source.refreshPicker(accountId, 'catalog').catalog).toMatchObject({
      state: 'ready',
      failedAt: h.clock.now - 90_000,
    });
    await h.idle();
    expect(boots()).toBe(before + 1);
    h.clock.now = NOW + 60_000 + 6 * 60 * 60_000;
    h.source.refreshPicker(accountId, 'catalog');
    await h.idle();
    expect(boots()).toBe(before + 2);
    // A workspace whose read succeeded can be saved with no channel chosen.
    h.source.setSelection(accountId, []);
    await h.idle();
    expect(h.rows()[0]?.[2]).not.toBe('Choose which conversations to import.');
  });

  it('suggestions missing when the picker opens are searched for, at most once a minute; Check again is held to the same interval', async () => {
    const h = harness();
    await h.source.module.connect({});
    const accountId = h.events.find((e) => e.state === 'done')!.accountId!;
    const suggests = (): number => h.helperCalls.filter((c) => c.args[1] === 'suggest').length;
    const before = suggests();
    // As after a sign-in whose suggestion search failed: the sign-in's own search counts, so opening the picker at once searches nothing.
    h.db
      .prepare('UPDATE slack_accounts SET suggest_read_at=NULL, suggest_failed_at=? WHERE account_id=?')
      .run(NOW, accountId);
    expect(h.source.picker(accountId).suggestions.state).toBe('unavailable');
    await h.idle();
    expect(suggests()).toBe(before);
    h.clock.now += 60_000;
    expect(h.source.picker(accountId).suggestions.state).toBe('loading');
    await h.idle();
    expect(suggests()).toBe(before + 1);
    expect(h.source.picker(accountId).suggestions).toEqual({ state: 'ready', readAt: NOW + 60_000 });
    // Within the minute neither opening nor Check again searches again.
    h.db.prepare('UPDATE slack_accounts SET suggest_read_at=NULL WHERE account_id=?').run(accountId);
    expect(h.source.picker(accountId).suggestions.state).toBe('unavailable');
    expect(h.source.refreshPicker(accountId, 'suggestions').suggestions.state).toBe('unavailable');
    await h.idle();
    expect(suggests()).toBe(before + 1);
  });

  it('Free up space works for a workspace disconnected with its data kept, locally and without a session; refused while a deletion is pending', async () => {
    const h = harness();
    const accountId = await connected(h);
    // The channels whose messages carry files.
    h.source.setSelection(
      accountId,
      [C.design, C.eng, C.random].map((conversationId) => ({ conversationId, selected: true })),
    );
    await h.idle();
    await disconnectSource(h.db, 'slack', 'keep', ports(h), accountId);
    expect(existsSync(credentialFile(DEFAULT_KEY))).toBe(false);
    // An old, unopened downloaded copy of a retained message.
    const file = join(userData, 'source-files', 'slack', accountId, 'old.pdf');
    const relative = `${accountId}/old.pdf`;
    mkdirSync(join(userData, 'source-files', 'slack', accountId), { recursive: true });
    writeFileSync(file, 'old bytes');
    const attachment = h.db
      .prepare(
        'SELECT a.id, a.record_id FROM slack_attachments a JOIN slack_attachment_downloads d ON d.attachment_id=a.id WHERE d.account_id=? LIMIT 1',
      )
      .get(accountId) as { id: string; record_id: string } | undefined;
    expect(attachment).toBeDefined();
    h.db
      .prepare('UPDATE slack_messages SET timestamp=? WHERE record_id=?')
      .run(NOW - 200 * 86_400_000, attachment!.record_id);
    h.db
      .prepare(
        `UPDATE slack_attachment_downloads SET state='downloaded',relative_path=?,byte_count=9,last_viewed_at=NULL,requested_at=NULL WHERE attachment_id=?`,
      )
      .run(relative, attachment!.id);
    const calls = h.helperCalls.length;
    expect(await h.source.freeFiles(accountId)).toMatchObject({ files: 1 });
    expect(existsSync(file)).toBe(false);
    expect(h.helperCalls).toHaveLength(calls);
    expect(
      h.db.prepare('SELECT state FROM slack_attachment_downloads WHERE attachment_id=?').pluck().get(attachment!.id),
    ).toBe('on-demand');
    expect(h.count('SELECT count(*) n FROM slack_messages WHERE record_id=?', attachment!.record_id)).toBe(1);
    // A deletion accepted and not yet run: nothing is freed.
    acceptSourceRetention(h.db, ['slack'], 'delete', accountId);
    await expect(h.source.freeFiles(accountId)).rejects.toMatchObject({ code: 'slack-cleanup-pending' });
  });

  it('Free up space for an importing workspace whose credential is gone or unreadable still frees locally, never a success with nothing done', async () => {
    const h = harness();
    const accountId = await connected(h);
    h.source.setSelection(
      accountId,
      [C.design, C.eng, C.random].map((conversationId) => ({ conversationId, selected: true })),
    );
    await h.idle();
    const dir = join(userData, 'source-files', 'slack', accountId);
    mkdirSync(dir, { recursive: true });
    const attachments = h.db
      .prepare(
        'SELECT a.id, a.record_id FROM slack_attachments a JOIN slack_attachment_downloads d ON d.attachment_id=a.id WHERE d.account_id=? ORDER BY a.id LIMIT 2',
      )
      .all(accountId) as Array<{ id: string; record_id: string }>;
    expect(attachments).toHaveLength(2);
    const old = (i: number): string => {
      const a = attachments[i]!;
      writeFileSync(join(dir, `old-${i}.pdf`), 'old bytes');
      h.db.prepare('UPDATE slack_messages SET timestamp=? WHERE record_id=?').run(NOW - 200 * 86_400_000, a.record_id);
      h.db
        .prepare(
          `UPDATE slack_attachment_downloads SET state='downloaded',relative_path=?,byte_count=9,last_viewed_at=NULL,requested_at=NULL WHERE attachment_id=?`,
        )
        .run(`${accountId}/old-${i}.pdf`, a.id);
      return join(dir, `old-${i}.pdf`);
    };
    const calls = h.helperCalls.filter((c) => c.args[1] === 'files-fetch').length;
    // Undecryptable credential.
    const first = old(0);
    h.cipher.current = {
      encrypt: async (t) => Buffer.from(t, 'utf8'),
      decrypt: async () => {
        throw new Error('keychain changed');
      },
    };
    expect(await h.source.freeFiles(accountId)).toEqual({ files: 1, bytes: 9 });
    expect(existsSync(first)).toBe(false);
    // No credential file at all.
    rmSync(credentialFile(DEFAULT_KEY));
    const second = old(1);
    expect(await h.source.freeFiles(accountId)).toEqual({ files: 1, bytes: 9 });
    expect(existsSync(second)).toBe(false);
    expect(getSourceConnection(h.db, accountId).enabled).toBe(1);
    expect(h.helperCalls.filter((c) => c.args[1] === 'files-fetch')).toHaveLength(calls);
  });

  it("a confirmed Free up space that meets the file run in the worker's slot waits for it instead of failing", async () => {
    const h = harness();
    const accountId = await connected(h);
    const real = h.backfill.getMockImplementation()!;
    let refused = 0;
    h.backfill.mockImplementation(async (spec: { kind: string; step?: string }, ...rest: unknown[]) => {
      if (spec.step === 'free-files' && refused++ === 0) throw new SourceContractError('slack-import-already-running');
      return real(spec, ...rest);
    });
    await expect(h.source.freeFiles(accountId)).resolves.toEqual({ files: 0, bytes: 0 });
    expect(refused).toBe(2);
  });

  it('after a keep-Disconnect, Sign in again asks for the picker again (it opens before any history), and DMs import once it is saved', async () => {
    const h = harness();
    await h.source.module.connect({});
    const accountId = h.events.find((e) => e.state === 'done')!.accountId!;
    // Saved with nothing chosen: only the account's confirmation records it.
    h.db.prepare("UPDATE slack_conversations SET selected_by='default' WHERE account_id=?").run(accountId);
    h.source.setSelection(accountId, []);
    await h.idle();
    await disconnectSource(h.db, 'slack', 'keep', ports(h), accountId);
    h.db.prepare("UPDATE slack_conversations SET selected_by='default' WHERE account_id=?").run(accountId);
    h.events.length = 0;
    await h.source.module.connect({ accountKey: DEFAULT_KEY });
    expect(h.events.at(-1)).toMatchObject({ state: 'done', accountId });
    // Not silent: the row asks for the picker, and nothing imports until it is saved.
    expect(h.rows()[0]).toEqual([DEFAULT_KEY, 'importing', 'Choose which conversations to import.']);
    const walks = (): string[] => h.helperCalls.filter((c) => c.args[1] === 'sync').map((c) => c.args.join(' '));
    const before = walks().length;
    h.source.setSelection(accountId, []);
    await h.idle();
    expect(h.rows()[0]?.[2]).not.toBe('Choose which conversations to import.');
    // DMs are selected by default (a DM that appears later too): the first check after the save walks them.
    expect(walks().length).toBe(before + 1);
    expect(
      h.db
        .prepare("SELECT count(*) FROM slack_conversations WHERE account_id=? AND kind IN ('im','mpim') AND selected=0")
        .pluck()
        .get(accountId),
    ).toBe(0);
    expect(
      h.count(
        "SELECT count(*) n FROM slack_messages WHERE account_id=? AND conversation_kind IN ('im','mpim')",
        accountId,
      ),
    ).toBeGreaterThan(0);
  });
});

describe('a browser Slack sign-in (macOS sheet)', () => {
  const REDEEM = `https://slack.com/api/auth.loginMagicBulk?magic_tokens=z-app-T0FIXTURE-${SECRET_HANDOFF_KEY}&ssb=1`;
  const settled = async (h: SlackHarness): Promise<void> => {
    await h.idle();
    await new Promise((r) => setTimeout(r, 20));
  };

  it('signs in through the sheet: the hidden window redeems the hand-off, saved with origin window', async () => {
    const h = harness();
    await h.source.module.connect({ signInId: 'browser-attempt-1', slackBrowser: true });
    expect(signInStates(h.events)).toEqual(['opened', 'verifying', 'reading-catalog', 'done']);
    expect(h.webAuth.started).toEqual([
      { url: 'https://slack.com/ssb/redirect', callbackScheme: 'slack', prefersEphemeral: false },
    ]);
    expect(h.openWindow).toHaveBeenCalledWith({ show: false });
    expect(h.windows[0]!.shown).toBe(false);
    expect(h.windows[0]!.loads[0]).toBe(REDEEM);
    expect(h.windows[0]!.loads[1]).toBe('https://app.slack.com/client/T0FIXTURE');
    await expect(loadSlackCredential(stateDir, identitySlackCipher, DEFAULT_KEY)).resolves.toMatchObject({
      origin: 'window',
    });
  });

  it('a cancelled sheet stores nothing and opens no window', async () => {
    const h = harness();
    h.webAuth.next = { kind: 'cancelled' };
    await h.source.module.connect({ signInId: 'browser-attempt-1', slackBrowser: true });
    expect(signInStates(h.events)).toEqual(['opened', 'cancelled']);
    expect(h.openWindow).not.toHaveBeenCalled();
    expect(existsSync(credentialFile(DEFAULT_KEY))).toBe(false);
  });

  it('a sheet that cannot start, or no sheet at all, is browser-unavailable', async () => {
    const h = harness();
    h.webAuth.next = { kind: 'failed', code: 'presentation' };
    await h.source.module.connect({ signInId: 'browser-attempt-1', slackBrowser: true });
    expect(h.events.at(-1)).toEqual({ signInId: 'browser-attempt-1', state: 'failed', error: 'browser-unavailable' });
    h.webAuth.available = false;
    await h.source.module.connect({ signInId: 'browser-attempt-2', slackBrowser: true });
    expect(h.events.at(-1)).toEqual({ signInId: 'browser-attempt-2', state: 'failed', error: 'browser-unavailable' });
    expect(h.webAuth.started).toHaveLength(1);
    expect(h.openWindow).not.toHaveBeenCalled();
  });

  it('a hand-off that is not a magic-login link is refused before anything loads', async () => {
    const h = harness();
    h.webAuth.next = { kind: 'callback', url: 'slack://open?team=T0FIXTURE' };
    await h.source.module.connect({ signInId: 'browser-attempt-1', slackBrowser: true });
    expect(h.events.at(-1)).toEqual({ signInId: 'browser-attempt-1', state: 'failed', error: 'handoff-refused' });
    expect(h.openWindow).not.toHaveBeenCalled();
  });

  it('a hand-off Slack does not accept is refused, nothing stored', async () => {
    const h = harness();
    h.behaviour.handoff = 'refused';
    await h.source.module.connect({ signInId: 'browser-attempt-1', slackBrowser: true });
    expect(signInStates(h.events)).toEqual(['opened', 'verifying', 'failed']);
    expect(h.events.at(-1)).toEqual({ signInId: 'browser-attempt-1', state: 'failed', error: 'handoff-refused' });
    expect(h.windows[0]!.loads).toEqual([REDEEM]);
    expect(h.windows[0]!.closedByBrief).toBe(true);
    expect(existsSync(credentialFile(DEFAULT_KEY))).toBe(false);
  });

  it("a hidden redemption that never answers ends within its own bound, not the window's 15 minutes", async () => {
    const h = harness();
    h.behaviour.handoff = 'silent';
    const began = Date.now();
    await h.source.module.connect({ signInId: 'browser-attempt-1', slackBrowser: true });
    expect(signInStates(h.events)).toEqual(['opened', 'verifying', 'failed']);
    expect(h.events.at(-1)).toEqual({ signInId: 'browser-attempt-1', state: 'failed', error: 'timed-out' });
    expect(h.windows[0]!.closedByBrief).toBe(true);
    expect(Date.now() - began).toBeLessThan(5_000);
    expect(existsSync(credentialFile(DEFAULT_KEY))).toBe(false);
  });

  it('cancel while the sheet is open ends the sheet: cancelled, no window', async () => {
    const h = harness();
    h.webAuth.next = 'pending';
    const signing = h.source.module.connect({ signInId: 'browser-attempt-1', slackBrowser: true });
    await vi.waitFor(() => expect(h.webAuth.started).toHaveLength(1));
    await h.source.module.cancel?.(undefined);
    await signing;
    expect(h.webAuth.cancelled).toBe(1);
    expect(signInStates(h.events)).toEqual(['opened', 'cancelled']);
    expect(h.openWindow).not.toHaveBeenCalled();
  });

  it('a late sheet result after abort is ignored: no window, no second terminal event', async () => {
    const h = harness();
    h.webAuth.next = 'pending';
    const signing = h.source.module.connect({ signInId: 'browser-attempt-1', slackBrowser: true });
    await vi.waitFor(() => expect(h.webAuth.started).toHaveLength(1));
    await h.source.module.cancel?.(undefined);
    await signing;
    h.webAuth.resolve({ kind: 'callback', url: `slack://T0FIXTURE/magic-login/${SECRET_HANDOFF_KEY}` });
    await settled(h);
    expect(signInStates(h.events)).toEqual(['opened', 'cancelled']);
    expect(h.openWindow).not.toHaveBeenCalled();
    expect(existsSync(credentialFile(DEFAULT_KEY))).toBe(false);
  });

  it('a second start while the sheet is open is already-signing-in; the sheet starts once', async () => {
    const h = harness();
    h.webAuth.next = 'pending';
    const first = h.source.module.connect({ signInId: 'browser-attempt-1', slackBrowser: true });
    await vi.waitFor(() => expect(h.webAuth.started).toHaveLength(1));
    await h.source.module.connect({ signInId: 'browser-attempt-2', slackBrowser: true });
    expect(h.events.at(-1)).toEqual({ signInId: 'browser-attempt-2', state: 'failed', error: 'already-signing-in' });
    expect(h.webAuth.started).toHaveLength(1);
    h.webAuth.resolve({ kind: 'cancelled' });
    await first;
  });

  it('Sign in again through the browser as another account is refused as wrong-account', async () => {
    const h = harness();
    await h.source.module.connect({ signInId: 'browser-attempt-1', slackBrowser: true });
    h.env.SLACRAWL_STUB_ACCOUNT = 'second';
    h.behaviour.team = FIXTURE_TEAMS.second.team;
    h.webAuth.next = {
      kind: 'callback',
      url: `slack://${FIXTURE_TEAMS.second.team}/magic-login/${SECRET_HANDOFF_KEY}`,
    };
    h.events.length = 0;
    await h.source.module.connect({ signInId: 'browser-attempt-2', slackBrowser: true, accountKey: DEFAULT_KEY });
    expect(h.events.at(-1)).toMatchObject({ signInId: 'browser-attempt-2', state: 'failed', error: 'wrong-account' });
    expect(h.events.at(-1)?.expected).toBeDefined();
    expect(h.webAuth.started).toHaveLength(2);
    expect(h.windows.every((w) => !w.shown)).toBe(true);
  });

  it('the hand-off, token and cookie appear in no event or log line', async () => {
    const h = harness();
    const lines: unknown[][] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void lines.push(a)),
    );
    try {
      await h.source.module.connect({ signInId: 'browser-attempt-1', slackBrowser: true });
      h.behaviour.handoff = 'refused';
      await h.source.module.connect({ signInId: 'browser-attempt-2', slackBrowser: true, accountKey: DEFAULT_KEY });
    } finally {
      for (const s of spies) s.mockRestore();
    }
    expect(h.webAuth.started).toHaveLength(2);
    const seen = JSON.stringify({ events: h.events, lines: lines.map((l) => l.map(String)) });
    for (const part of [SECRET_HANDOFF_KEY, 'magic-login', 'z-app-', ...SECRET_PARTS]) expect(seen).not.toContain(part);
  });

  it('Disconnect signs a browser session out, like a window session', async () => {
    const h = harness();
    await h.source.module.connect({ signInId: 'browser-attempt-1', slackBrowser: true });
    const accountId = h.events.find((e) => e.state === 'done')!.accountId!;
    expect(h.webAuth.started).toHaveLength(1);
    expect(await disconnectSource(h.db, 'slack', 'keep', ports(h), accountId)).toEqual({ cleanup: 'complete' });
    expect(h.helperCalls.filter((c) => c.args[1] === 'auth-signout')).toHaveLength(1);
    expect(h.rows()).toEqual([[DEFAULT_KEY, 'disconnected-retained', null]]);
  });
});
