/**
 * Add WhatsApp account on the browser path (add-browser-session-sources task 9.2): pairing in the visible Brief-owned
 * window, the paired number as the account, the 1-number limit, and a lost session that keeps the records.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const userData = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { join } = require('node:path') as typeof import('node:path');
  return mkdtempSync(join(tmpdir(), 'brief-whatsapp-browser-userdata-'));
});
vi.mock('electron', () => ({
  app: { getPath: () => userData, isPackaged: true, getLocaleCountryCode: () => 'US', getAppPath: () => '/app' },
}));

import { open, type Db } from '../../../db/index';
import { whatsappAccountKey, whatsappAccounts, whatsappStoreFor } from '../../../db/whatsapp/whatsappAccounts';
import { getSourceConnection } from '../../../db/source/sourceAccounts';
import type { BrowserAccountState } from '../../../shared/web/browserSession';
import type { ConnectorState } from '../../../shared/web/types';
import {
  browserSignInOutcome,
  type BrowserSignInRequest,
  type BrowserSignInResult,
} from '../../browser-session/signIn';
import type { BackfillSpec, RunBackfillResult } from '../../workers/backfill-protocol';
import { createConnectorStatusNotifier, createConnectorStatusSetter } from '../../connectorStatusNotifier';
import { RunSlots } from '../runSlots';
import type { SourceContext } from '../context';
import { createWhatsappSource } from './module';
import type { WhatsappBrowserPort } from './runtime';

const ADA = whatsappAccountKey('+15550001234');
const BOB = whatsappAccountKey('+15550009999');
const roots: string[] = [];
const dbs: Db[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dbs.splice(0)) d.close();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  rmSync(join(userData, 'connector-state'), { recursive: true, force: true });
});
afterAll(() => rmSync(userData, { recursive: true, force: true }));

const paired = (number: string): Extract<BrowserSignInResult, { kind: 'signed-in' }> => ({
  kind: 'signed-in',
  identity: { provider: 'whatsapp', accountKey: whatsappAccountKey(number), label: number, tenant: null },
});

/** The WhatsApp source on the browser path: a fake browser port whose sign-in answers `next`, and a run log. */
function harness(next: (request: BrowserSignInRequest) => BrowserSignInResult) {
  const root = mkdtempSync(join(tmpdir(), 'brief-whatsapp-browser-'));
  roots.push(root);
  const db = open(join(root, 'brief.db'));
  dbs.push(db);
  const states = new Map<string, BrowserAccountState>();
  const requests: BrowserSignInRequest[] = [];
  const port: WhatsappBrowserPort = {
    signIn: async (request) => {
      requests.push(request);
      const result = next(request);
      if (result.kind === 'signed-in') states.set(result.identity.accountKey, 'connected');
      return result;
    },
    spec: async (accountKey) => ({
      endpoint: 'ws://127.0.0.1:1/devtools/browser/x',
      account: { provider: 'whatsapp', accountKey },
      origins: { signIn: 'https://web.whatsapp.com', app: { web: 'https://web.whatsapp.com' }, siteDataDomains: [] },
    }),
    state: (accountKey) => states.get(accountKey) ?? null,
    contextSpec: (accountKey) => ({
      endpoint: '',
      account: { provider: 'whatsapp', accountKey },
      origins: { signIn: 'https://web.whatsapp.com', app: { web: 'https://web.whatsapp.com' }, siteDataDomains: [] },
    }),
  };
  const runs: BackfillSpec[] = [];
  const backfill = vi.fn(async (spec: BackfillSpec): Promise<RunBackfillResult> => {
    runs.push(spec);
    return { batchesProcessed: 0, contentSeen: 0, contactsSeen: 0, durationMs: 0 };
  });
  const connectorStatus = new Map<string, ConnectorState>();
  const ctx: SourceContext = {
    get db() {
      return db;
    },
    runs: new RunSlots(),
    connectorStatus,
    setStatus: createConnectorStatusSetter(
      connectorStatus,
      createConnectorStatusNotifier(() => undefined),
    ),
    backfill: backfill as unknown as SourceContext['backfill'],
    scheduledAborts: new Map(),
    scheduledSettlements: new Map(),
    stopScheduled: async () => undefined,
    statusChanged: vi.fn(),
  };
  const source = createWhatsappSource(ctx, {
    storesRoot: join(root, 'whatsapp', 'stores'),
    recoverAccount: async () => undefined,
    browser: port,
  });
  const idle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    await Promise.all(ctx.runs.keys('whatsapp').map((key) => ctx.runs.running(key)));
  };
  return {
    db,
    source,
    requests,
    runs,
    states,
    idle,
    backfill,
    connectorStatus,
    storesRoot: join(root, 'whatsapp', 'stores'),
  };
}

describe('Add WhatsApp account on the browser path (task 9.2)', () => {
  it('pairs in the visible window, binds the paired number and imports through the page', async () => {
    const h = harness(() => paired('+15550001234'));
    await h.source.module.connect({});
    expect(h.requests).toEqual([{ provider: 'whatsapp', mode: 'connect', signal: expect.any(AbortSignal) }]);
    const [account] = whatsappAccounts(h.db);
    expect(account?.account_key).toBe(ADA);
    expect(getSourceConnection(h.db, account!.id).enabled).toBe(1);
    expect(whatsappStoreFor(h.db, account!.id)).toMatchObject({
      own_jid: '15550001234@s.whatsapp.net',
      link_state: 'linked',
    });
    await h.idle();
    const first = h.runs[0];
    expect(first?.kind === 'whatsapp' ? [first.step, !!first.browser] : null).toEqual(['messages', true]);
  });

  // Value: protects=Connect returns once the number is bound and importing, while the long first walk of due chats
  // goes on (about 70 minutes on the real account); fails_when=Connect waits for the whole first walk, so Settings
  // shows a Connect in progress for an hour; why_new=real app re-run 2026-12-07 (the Connect call did not return
  // while 246 chats were due); seam=none
  it('returns from Connect while the first import still runs, then starts history and media after it', async () => {
    const h = harness(() => paired('+15550001234'));
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    h.backfill.mockImplementation(async (spec: BackfillSpec): Promise<RunBackfillResult> => {
      h.runs.push(spec);
      await held;
      return { batchesProcessed: 0, contentSeen: 0, contactsSeen: 0, durationMs: 0 };
    });
    const outcome = await Promise.race([
      h.source.module.connect({}).then(() => 'returned'),
      new Promise((resolve) => setTimeout(() => resolve('waiting'), 1_000)),
    ]);
    expect(outcome).toBe('returned');
    expect(h.runs.map((s) => (s.kind === 'whatsapp' ? s.step : null))).toEqual(['messages']);
    release();
    await h.idle();
    await vi.waitFor(() => expect(h.runs.some((s) => s.kind === 'whatsapp' && s.step === 'history')).toBe(true));
  });

  // Value: protects=a failed first import sets no row text in memory: the row reads the run's outcome from the sync
  // status, so a later check that imports clears it (make-source-imports-resilient D10, 10.5); fails_when=the row keeps
  // a failure text in memory after the first import; why_new=make-source-imports-resilient 10.5; seam=none
  it('sets no row text in memory when the first import fails', async () => {
    const h = harness(() => paired('+15550001234'));
    h.backfill.mockRejectedValue(Object.assign(new Error('whatsapp-unreachable'), { code: 'whatsapp-unreachable' }));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await h.source.module.connect({});
    await h.idle();
    expect(h.backfill).toHaveBeenCalled();
    expect(h.connectorStatus.get('whatsapp')).toEqual({ id: 'whatsapp', status: 'connected' });
  });

  // Value: protects=a linked session from before the window connects on the user's click in the signed-in chooser,
  // with no window; fails_when=chooseSignedIn opens the pairing window or binds nothing; why_new=real app re-run
  // 2026-12-07 (WhatsApp could not connect a linked session after review finding 10); seam=none
  it('a chosen linked number binds with no window and imports through the page', async () => {
    const h = harness(() => paired('+15550001234'));
    await h.source.module.connect({ accountKey: ADA, chooseSignedIn: true });
    expect(h.requests).toEqual([
      {
        provider: 'whatsapp',
        mode: 'choose',
        expected: { provider: 'whatsapp', accountKey: ADA },
        signal: expect.any(AbortSignal),
      },
    ]);
    const [account] = whatsappAccounts(h.db);
    expect(account?.account_key).toBe(ADA);
    expect(getSourceConnection(h.db, account!.id).enabled).toBe(1);
    await h.idle();
    expect(h.runs[0]?.kind).toBe('whatsapp');
  });

  it('refuses another number at Reconnect and keeps the account unchanged', async () => {
    const results: BrowserSignInResult[] = [
      paired('+15550001234'),
      { kind: 'wrong-account', identity: paired('+15550009999').identity },
    ];
    const h = harness(() => results.shift()!);
    await h.source.module.connect({});
    const [account] = whatsappAccounts(h.db);
    const before = getSourceConnection(h.db, account!.id);
    const state = await h.source.module.connect({ accountKey: ADA });
    expect(h.requests.at(-1)).toEqual({
      provider: 'whatsapp',
      mode: 'reconnect',
      expected: { provider: 'whatsapp', accountKey: ADA },
      signal: expect.any(AbortSignal),
    });
    // The connect block states the outcome `wrong-account` from the sign-in progress (D2). The row says nothing.
    expect(state.error).toBeUndefined();
    expect(getSourceConnection(h.db, account!.id)).toEqual(before);
    expect(whatsappAccounts(h.db).map((a) => a.account_key)).toEqual([ADA]);
  });

  it('refuses a second number before any window, and writes no error text', async () => {
    const h = harness(() => ({ kind: 'limit', connectedLabel: '+15550001234' }));
    const state = await h.source.module.connect({});
    // The connect block states the outcome `limit` with the linked number (D2).
    expect(state.error).toBeUndefined();
    expect(whatsappAccounts(h.db)).toEqual([]);
    expect(h.runs).toEqual([]);
  });

  // Value: protects=a sign-in result is said once, by the connect block; fails_when=Connect writes its own sentence
  // for a result into the connector error; why_new=clarify-source-connection-settings task 2.6
  it('a closed window changes nothing and writes no error text; nor does a refused sign-in', async () => {
    const h = harness(() => ({ kind: 'closed' }));
    expect((await h.source.module.connect({})).error).toBeUndefined();
    expect(browserSignInOutcome({ kind: 'closed' })).toBe('nobody-signed-in');
    expect(whatsappAccounts(h.db)).toEqual([]);
    expect(h.runs).toEqual([]);
    const other = paired('+15550009999').identity;
    for (const result of [
      { kind: 'busy' },
      { kind: 'unavailable', reason: 'not-installed' },
      { kind: 'already-connected', identity: other },
      { kind: 'several-signed-in', identities: [other, paired('+15550001234').identity] },
    ] as BrowserSignInResult[]) {
      const each = harness(() => result);
      expect((await each.source.module.connect({})).error).toBeUndefined();
      expect(whatsappAccounts(each.db)).toEqual([]);
    }
  });

  it('a lost session shows Sign-in needed, blocks checks and keeps the account; Reconnect keeps its generation', async () => {
    const h = harness(() => paired('+15550001234'));
    await h.source.module.connect({});
    await h.idle();
    const [account] = whatsappAccounts(h.db);
    const generation = getSourceConnection(h.db, account!.id).generation;
    h.states.set(ADA, 'sign-in-needed');
    expect(h.source.accountRows()).toEqual([expect.objectContaining({ key: ADA, state: 'sign-in-needed' })]);
    const runsBefore = h.runs.length;
    const result = await h.source.module.runScheduled!(account!.id, generation, 'check-1');
    expect(result).toMatchObject({ state: 'blocked', reason: 'reconnect-required', errorCode: 'sign-in-needed' });
    expect(h.runs.length).toBe(runsBefore);
    expect(getSourceConnection(h.db, account!.id).enabled).toBe(1);
    // Reconnect of the same number signs in again on the same binding: no new generation, no fresh walk.
    await h.source.module.connect({ accountKey: ADA });
    expect(getSourceConnection(h.db, account!.id).generation).toBe(generation);
    expect(h.source.accountRows()[0]?.state).not.toBe('sign-in-needed');
    expect(BOB).not.toBe(ADA);
  });

  // Value: protects=D9 step 4, a number of the helper era imports into a new binding; fails_when=Sign in again after
  // the upgrade keeps the helper-era epoch, generation and walk coverage; why_new=removal review 17.13 finding 1
  it('Sign in again of an upgraded number makes a new binding and a new generation', async () => {
    const h = harness(() => paired('+15550001234'));
    await h.source.module.connect({});
    await h.idle();
    const [account] = whatsappAccounts(h.db);
    const generation = getSourceConnection(h.db, account!.id).generation;
    const epoch = whatsappStoreFor(h.db, account!.id)!.epoch;
    // The upgrade pass (upgrade.ts) gives a number of the earlier path the state sign-in-again.
    h.states.set(ADA, 'sign-in-again');
    await h.source.module.connect({ accountKey: ADA });
    expect(getSourceConnection(h.db, account!.id).generation).toBeGreaterThan(generation);
    expect(whatsappStoreFor(h.db, account!.id)!.epoch).not.toBe(epoch);
  });
});

describe('WhatsApp Disconnect and boot cleanup (task 17.8)', () => {
  it.each(['keep', 'delete'] as const)(
    'Disconnect with %s removes the account folder and its binding; WhatsApp is not contacted',
    async (mode) => {
      const h = harness(() => paired('+15550001234'));
      await h.source.module.connect({});
      await h.idle();
      const [account] = whatsappAccounts(h.db);
      const store = whatsappStoreFor(h.db, account!.id)!;
      const folder = join(h.storesRoot, store.account_id);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'work.tmp'), 'run work');
      await h.source.module.retention!.release(
        mode,
        undefined as never,
        {
          accountIds: [account!.id],
          allAccounts: false,
        } as never,
      );
      expect(existsSync(folder)).toBe(false);
      expect(whatsappStoreFor(h.db, account!.id)).toBeUndefined();
      expect(h.requests).toHaveLength(1);
    },
  );

  it('boot removes work folders that no binding names, and keeps the bound one with its ownership files', async () => {
    const h = harness(() => paired('+15550001234'));
    await h.source.module.connect({});
    await h.idle();
    const [account] = whatsappAccounts(h.db);
    const bound = join(h.storesRoot, account!.id);
    const stray = join(h.storesRoot, 'store-of-an-earlier-version');
    mkdirSync(bound, { recursive: true });
    mkdirSync(stray, { recursive: true });
    writeFileSync(`${bound}.brief-owner`, 'owner');
    await h.source.module.afterReplay!();
    expect(existsSync(stray)).toBe(false);
    expect(existsSync(bound)).toBe(true);
    expect(existsSync(`${bound}.brief-owner`)).toBe(true);
  });
});
