/**
 * The 1 Apple connection on the browser path (add-browser-session-sources tasks 10.3 and 11.5): 1 sign-in connects the
 * 4 Apple sources, a second Apple Account is refused before any window, no import starts before the removal of the
 * earlier local data, site data alone activates nothing, and Disconnect of 1 Apple source stops the 4 as 1 group.
 * Apple Mail's afterReplay removes the private copies queued for cleanup (review fix F7).
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const userData = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { join } = require('node:path') as typeof import('node:path');
  return mkdtempSync(join(tmpdir(), 'brief-icloud-module-'));
});
vi.mock('electron', () => ({ app: { getPath: () => userData, isPackaged: true, getAppPath: () => '/app' } }));

import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { open, type Db } from '../../../db/index';
import { appleMailCleanupPage, queueAppleMailPathCleanup } from '../../../db/apple/appleMailFiles';
import * as appleMailFiles from '../../../db/apple/appleMailFiles';
import { browserAccountState, setBrowserAccountState } from '../../../db/browser/browserAccounts';
import { markUpgradeStep } from '../../../db/browser/browserUpgradeSteps';
import { getSourceConnection, setSourceEnabled, sourceAccountIds } from '../../../db/source/sourceAccounts';
import { markSourceCommitted } from '../../../db/source/sourceSync';
import { initializeSourceSyncSchedule, recordSourceSyncOutcome } from '../../../db/source/sourceSyncSchedule';
import { BROWSER_APPLE_SOURCES } from '../../../shared/web/browserSession';
import { sourceFailureText } from '../../../shared/web/sourceFailureCopy';
import type { ConnectorState } from '../../../shared/web/types';
import { appleRemovalStep } from '../../browser-session/appleUpgrade';
import {
  browserSignInOutcome,
  type BrowserSignInRequest,
  type BrowserSignInResult,
} from '../../browser-session/signIn';
import type { BackfillSpec, RunBackfillResult } from '../../workers/backfill-protocol';
import { seedLocalAppleMail } from '../../testing/appleMailSeed';
import { RunSlots } from '../runSlots';
import type { SourceContext } from '../context';
import { createIcloudSources, type AppleBrowserPort } from './icloud';

const ADA = 'ada@icloud.example';
let db: Db;
let specs: BackfillSpec[];
let results: BrowserSignInResult[];
let requests: BrowserSignInRequest[];
let runs: RunSlots;

const apple = (accountKey: string) => ({ provider: 'apple' as const, accountKey });
const port: AppleBrowserPort = {
  async signIn(request) {
    requests.push(request);
    const result = results.shift() ?? { kind: 'closed' };
    if (result.kind === 'signed-in')
      setBrowserAccountState(db, apple(result.identity.accountKey), 'connected', Date.now(), {
        label: result.identity.label,
        signedInAt: Date.now(),
      });
    return result;
  },
  spec: async (accountKey) => ({
    endpoint: 'ws://127.0.0.1:9/devtools/browser/fixture',
    account: apple(accountKey),
    origins: { signIn: 'http://icloud.apple.localhost:9', app: {}, siteDataDomains: [] },
  }),
  state: (accountKey) => browserAccountState(db, apple(accountKey)),
};

/** The worker's answer to each run spec. Default: 1 committed batch. */
let answer: (spec: BackfillSpec) => Promise<RunBackfillResult>;

function context(): SourceContext {
  const statuses = new Map<string, ConnectorState>();
  return {
    get db() {
      return db;
    },
    runs,
    connectorStatus: statuses,
    setStatus: (id, status, error) => {
      const state = { id, status, ...(error ? { error } : {}) } as ConnectorState;
      statuses.set(id, state);
      return state;
    },
    backfill: async (spec): Promise<RunBackfillResult> => {
      specs.push(spec);
      return answer(spec);
    },
    scheduledAborts: new Map(),
    scheduledSettlements: new Map(),
    stopScheduled: async () => undefined,
  };
}

const worker = { projectContacts: async () => ({ status: 'complete' }) };

const removalDone = (sources: readonly (typeof BROWSER_APPLE_SOURCES)[number][] = BROWSER_APPLE_SOURCES) => {
  for (const source of sources) markUpgradeStep(db, appleRemovalStep(source), Date.now());
};
const settled = async () => {
  for (let i = 0; i < 50 && runs.keys('').length > 0; i++) await new Promise((r) => setTimeout(r, 10));
};

beforeEach(() => {
  db = open(':memory:');
  specs = [];
  results = [];
  requests = [];
  runs = new RunSlots();
  answer = async () => ({ batchesProcessed: 1, contentSeen: 0, contactsSeen: 0, durationMs: 1 });
});
afterEach(() => {
  db.close();
});
afterAll(() => rmSync(userData, { recursive: true, force: true }));

describe('the Apple connection on the browser path', () => {
  it('starts eligible Apple Mail files before its metadata walk settles', async () => {
    removalDone();
    const pending = vi.spyOn(appleMailFiles, 'pendingAppleMailFile').mockReturnValue({ id: 'held-file' } as never);
    let release: () => void = () => {};
    answer = (spec) =>
      spec.kind === 'apple-mail' && spec.sourceModel.step !== 'files'
        ? new Promise((resolve) => {
            release = () => resolve({ batchesProcessed: 1, contentSeen: 0, contactsSeen: 0, durationMs: 1 });
          })
        : Promise.resolve({ batchesProcessed: 1, contentSeen: 0, contactsSeen: 0, durationMs: 1 });
    results.push({ kind: 'signed-in', identity: { provider: 'apple', accountKey: ADA, label: ADA, tenant: null } });
    const icloud = createIcloudSources(context(), port, worker);
    try {
      await icloud.module('apple-mail').connect();
      await vi.waitFor(() =>
        expect(specs.some((s) => s.kind === 'apple-mail' && s.sourceModel.step === 'files')).toBe(true),
      );
      expect(runs.keys('apple-mail:').some((key) => !key.includes(':files:'))).toBe(true);
    } finally {
      release();
      pending.mockRestore();
      await settled();
    }
  });
  it('connects the 4 Apple sources with 1 sign-in, each keyed by the Apple Account', async () => {
    removalDone();
    results.push({ kind: 'signed-in', identity: { provider: 'apple', accountKey: ADA, label: ADA, tenant: null } });
    const icloud = createIcloudSources(context(), port, worker);
    const state = await icloud.module('apple-notes').connect();
    await settled();
    expect(state.status).toBe('connected');
    expect(requests.map((r) => r.mode)).toEqual(['connect']);
    for (const kind of BROWSER_APPLE_SOURCES) {
      const ids = sourceAccountIds(db, kind);
      expect(ids).toHaveLength(1);
      expect(getSourceConnection(db, ids[0]!).enabled).toBe(1);
    }
    expect(new Set(specs.map((s) => s.kind))).toEqual(new Set(BROWSER_APPLE_SOURCES));
    expect(specs.every((s) => 'browser' in s && s.browser?.account.accountKey === ADA)).toBe(true);
    // A second Connect of another Apple source opens no window: the session is connected.
    await icloud.module('apple-mail').connect();
    expect(requests).toHaveLength(1);
  });

  // Value: protects=an Apple Account session from before the window connects the 4 sources on the user's click in the
  // signed-in chooser, with no window; fails_when=chooseSignedIn opens a sign-in window or binds nothing; why_new=real
  // app re-run 2026-12-07 (Apple could not connect a kept session after review finding 10); seam=none
  it('a chosen signed-in Apple Account binds with no window and connects the 4 sources', async () => {
    removalDone();
    results.push({ kind: 'signed-in', identity: { provider: 'apple', accountKey: ADA, label: ADA, tenant: null } });
    const icloud = createIcloudSources(context(), port, worker);
    await icloud.module('apple-mail').connect({ accountKey: ADA, chooseSignedIn: true });
    await settled();
    expect(requests.map((r) => [r.mode, r.expected?.accountKey])).toEqual([['choose', ADA]]);
    for (const kind of BROWSER_APPLE_SOURCES) expect(sourceAccountIds(db, kind)).toHaveLength(1);
  });

  it('shows each Apple source with its 1 account, its record count and the Apple session state', async () => {
    removalDone();
    results.push({ kind: 'signed-in', identity: { provider: 'apple', accountKey: ADA, label: ADA, tenant: null } });
    const icloud = createIcloudSources(context(), port, worker);
    await icloud.module('apple-mail').connect();
    await settled();
    const id = sourceAccountIds(db, 'apple-notes')[0]!;
    const facts = { [id]: { liveRecords: 7, records: 7, generation: 1 } };
    expect(icloud.module('apple-notes').statusExtras?.(facts)).toEqual({
      accounts: [{ id, key: ADA, label: ADA, count: 7, state: 'connected' }],
    });
    setBrowserAccountState(db, apple(ADA), 'needs-update', Date.now());
    expect(icloud.module('apple-notes').statusExtras?.(facts)?.accounts?.[0]?.state).toBe('needs-update');
    // No status snapshot: no invented zero, no rows.
    expect(icloud.module('apple-notes').statusExtras?.(undefined)).toEqual({});
  });

  it('refuses a second Apple Account before any window and connects nothing', async () => {
    removalDone();
    results.push({ kind: 'limit', connectedLabel: 'other@icloud.example' });
    const state = await createIcloudSources(context(), port, worker).module('apple-mail').connect();
    // The connect block states the outcome `limit` from the sign-in progress (D2). The row says nothing.
    expect(state.error).toBeUndefined();
    expect(sourceAccountIds(db, 'apple-mail')).toEqual([]);
    expect(specs).toEqual([]);
  });

  // Value: protects=a sign-in result is said once, by the connect block; fails_when=Connect writes its own sentence
  // for a result into the connector error; why_new=clarify-source-connection-settings task 2.6
  it('writes no error text for a sign-in result or a sign-in that throws (D2)', async () => {
    removalDone();
    const other = {
      provider: 'apple' as const,
      accountKey: 'bo@icloud.example',
      label: 'bo@icloud.example',
      tenant: null,
    };
    results.push(
      { kind: 'closed' },
      { kind: 'busy' },
      { kind: 'unavailable', reason: 'not-installed' },
      { kind: 'already-connected', identity: other },
      { kind: 'several-signed-in', identities: [other, { ...other, accountKey: ADA, label: ADA }] },
    );
    const icloud = createIcloudSources(context(), port, worker);
    for (let i = 0; i < 5; i++) expect((await icloud.module('apple-mail').connect()).error).toBeUndefined();
    expect(browserSignInOutcome({ kind: 'closed' })).toBe('nobody-signed-in');
    const throwing = createIcloudSources(
      context(),
      {
        ...port,
        signIn: async () => {
          throw new Error('page text');
        },
      },
      worker,
    );
    expect((await throwing.module('apple-mail').connect()).error).toBeUndefined();
    expect(sourceAccountIds(db, 'apple-mail')).toEqual([]);
  });

  it('starts no import of a source whose earlier local data is not removed yet', async () => {
    removalDone(['apple-mail', 'apple-notes', 'apple-contacts']);
    results.push({ kind: 'signed-in', identity: { provider: 'apple', accountKey: ADA, label: ADA, tenant: null } });
    await createIcloudSources(context(), port, worker).module('apple-mail').connect();
    await settled();
    expect(specs.map((s) => s.kind)).not.toContain('apple-calendar');
    expect(sourceAccountIds(db, 'apple-calendar')).toEqual([]);
  });

  it('activates no account from the site data alone', async () => {
    removalDone();
    setBrowserAccountState(db, apple(ADA), 'connected', Date.now(), { label: ADA, signedInAt: Date.now() });
    const icloud = createIcloudSources(context(), port, worker);
    for (const kind of BROWSER_APPLE_SOURCES) await icloud.module(kind).resume?.([]);
    await settled();
    expect(specs).toEqual([]);
    for (const kind of BROWSER_APPLE_SOURCES) expect(sourceAccountIds(db, kind)).toEqual([]);
  });
});

// Value: protects=an Apple row reads its failure from the recorded run outcome and the 1 catalog of texts, with no note
// in memory (make-source-imports-resilient 15.1, D10, D11); fails_when=a row keeps the note of a failed run after a
// later check committed a page, a disconnected row shows an old note, or a row shows a text that is not the catalog's;
// why_new=make-source-imports-resilient 15.1; seam=the worker (ctx.backfill)
describe.each(BROWSER_APPLE_SOURCES)('the %s row (make-source-imports-resilient 15.1)', (kind) => {
  const CODE = 'icloud-unavailable';
  /** Connects the Apple Account, and gives the source's account and its row reader. */
  async function connected() {
    removalDone();
    results.push({ kind: 'signed-in', identity: { provider: 'apple', accountKey: ADA, label: ADA, tenant: null } });
    const ctx = context();
    const icloud = createIcloudSources(ctx, port, worker);
    await icloud.module(kind).connect();
    await settled();
    const id = sourceAccountIds(db, kind)[0]!;
    const generation = getSourceConnection(db, id).generation;
    initializeSourceSyncSchedule(db);
    const facts = { [id]: { liveRecords: 3, records: 3, generation } };
    const row = () => icloud.module(kind).statusExtras?.(facts)?.accounts?.[0];
    const note = () => ctx.connectorStatus.get(kind)?.error;
    return { ctx, icloud, id, generation, row, note };
  }
  /** A scheduled check whose run fails. The schedule runtime records its outcome, as it does after each check. */
  async function failedCheck(s: Awaited<ReturnType<typeof connected>>, failedAt: number): Promise<void> {
    answer = async () => ({
      batchesProcessed: 0,
      contentSeen: 0,
      contactsSeen: 0,
      durationMs: 1,
      accountOutcomes: [{ accountId: s.id, generation: s.generation, state: 'failed', errorCode: CODE }],
    });
    await s.icloud.module(kind).runScheduled!(s.id, s.generation, 'k-failed');
    recordSourceSyncOutcome(db, s.id, s.generation, {
      state: 'failed',
      nextEligibleAt: failedAt + 60_000,
      failureCount: 1,
      errorCode: CODE,
      failedAt,
    });
  }

  it('shows a scheduled failure with the catalog text, and a later committed page leaves no note', async () => {
    const s = await connected();
    const failedAt = Date.now();
    await failedCheck(s, failedAt);
    expect(s.row()).toMatchObject({ state: 'interrupted', message: sourceFailureText(CODE, kind) });
    expect(s.row()?.message).not.toContain(CODE);

    // A scheduled check commits a page and yields. Nothing records a new outcome yet: the commit alone ends the note.
    answer = async () => {
      markSourceCommitted(db, s.id, failedAt + 1);
      return { batchesProcessed: 1, contentSeen: 1, contactsSeen: 0, durationMs: 1, yielded: true };
    };
    await s.icloud.module(kind).runScheduled!(s.id, s.generation, 'k-committed');
    await s.icloud.module(kind).resume?.([]);
    await settled();
    expect(s.row()).toMatchObject({ state: 'connected' });
    expect(s.row()?.message).toBeUndefined();
    expect(s.note()).toBeUndefined();
  });

  it('shows no old note on a disconnected row', async () => {
    const s = await connected();
    // A launch run fails, then a scheduled check fails.
    answer = async () => {
      throw Object.assign(new Error(CODE), { code: CODE });
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await s.icloud.module(kind).resume?.([]);
      await settled();
    } finally {
      warn.mockRestore();
    }
    await failedCheck(s, Date.now());
    s.icloud.module(kind).cancel!();
    expect(s.row()).toEqual({ id: s.id, key: ADA, label: ADA, count: 3, state: 'disconnected-retained' });
    expect(s.note()).toBeUndefined();
  });
});

describe('Apple Mail afterReplay (F7)', () => {
  it('removes a private copy queued for cleanup, even while Mail stays disconnected', async () => {
    const { account, file } = await seedLocalAppleMail(db, join(userData, 'source-files', 'apple-mail'));
    expect(existsSync(file!.path)).toBe(true);
    const relative = db
      .prepare('SELECT relative_path FROM apple_mail_attachment_downloads WHERE attachment_id=?')
      .pluck()
      .get(file!.id) as string;
    // An earlier removal that did not finish (a record a narrowed window dropped) left it journaled.
    queueAppleMailPathCleanup(db, account.id, relative);
    db.prepare('DELETE FROM source_records WHERE id=(SELECT record_id FROM apple_mail_attachments WHERE id=?)').run(
      file!.id,
    );
    setSourceEnabled(db, account.id, false);
    expect(getSourceConnection(db, account.id).enabled).toBe(0);
    await createIcloudSources(context(), port, worker).module('apple-mail').afterReplay!();
    expect(existsSync(file!.path)).toBe(false);
    expect(appleMailCleanupPage(db)).toEqual([]);
  });
});
