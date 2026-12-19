/**
 * Microsoft accounts through the browser session (add-browser-session-sources task 7.4): Add Microsoft account signs in
 * through the visible browser window, the signed-in page's address and tenant identify the account, the run spec
 * carries the account's browser session and no token, each account shows 1 of the 4 connection states, Cancel pauses
 * an account, a failed run shows on its row, boot resumes only connected accounts, and Disconnect of 1 account stops
 * its sources as 1 group.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rmSync } from 'node:fs';
import { join } from 'node:path';

const userData = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { join } = require('node:path') as typeof import('node:path');
  return mkdtempSync(join(tmpdir(), 'brief-outlook-browser-'));
});
vi.mock('electron', () => ({
  app: { getPath: () => userData, isPackaged: true, getLocaleCountryCode: () => 'US', getAppPath: () => '/app' },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: { openExternal: async () => undefined },
}));

import type { Db } from '../../../db/index';
import { browserAccountState, setBrowserAccountState } from '../../../db/browser/browserAccounts';
import { microsoftAccount, microsoftAccounts } from '../../../db/microsoft/microsoftAccounts';
import { outlookMailAccounts } from '../../../db/outlook-mail/outlookMailAccounts';
import { getSourceConnection } from '../../../db/source/sourceAccounts';
import { beginSourceOperation } from '../../../db/source/sourceAccounts';
import { outlookMailRepository } from '../../../db/outlook-mail/outlookMail';
import { fixturePayload } from '../../../index/testing/sourceFixture';
import { SourceIngestion } from '../../../index/sourceIngestion';
import { runAsBrowserCheck } from '../../browser-session/checkRuns';
import { removeSourceRecords } from '../../../db/source/sourceRetention';
import { removeInboxAccountState } from '../../../db/inbox/inboxRetention';
import { microsoftAccountKey, MICROSOFT_CONSUMER_TENANT } from '../../../source/accountKeys';
import type { SourceKind } from '../../../source/contract';
import type { BrowserAccountState } from '../../../shared/web/browserSession';
import type { SignedInIdentity } from '../../browser-session/identity';
import {
  browserSignInOutcome,
  type BrowserSignInRequest,
  type BrowserSignInResult,
} from '../../browser-session/signIn';
import { disconnectSource } from '../../sourceRetention';
import { recordExplicitSyncResult } from '../../sourceSyncRuntime';
import type { BackfillSpec, RunBackfillResult } from '../../workers/backfill-protocol';
import type { SourceModule } from '../module';
import { retentionPortsFor } from '../registry';
import type { MicrosoftBrowserPort } from './browserOutlook';
import { outlookFailureMessage, outlookSlot } from './outlookMail';
import { outlookHarness, type OutlookHarness } from './testing/harness';

const WORK = '11111111-1111-1111-1111-111111111111';
const OTHER_WORK = '22222222-2222-2222-2222-222222222222';
const who = (tenant: string, email: string): SignedInIdentity => ({
  provider: 'microsoft',
  accountKey: microsoftAccountKey(tenant, email),
  label: email,
  tenant,
});

interface FakePort {
  port: MicrosoftBrowserPort;
  requests: BrowserSignInRequest[];
  next(result: BrowserSignInResult): void;
}

/** Main's browser session for Microsoft, played by the test: each sign-in answers the next queued result. */
function fakePort(db: () => Db): FakePort {
  const results: BrowserSignInResult[] = [];
  const requests: BrowserSignInRequest[] = [];
  const key = (accountKey: string) => ({ provider: 'microsoft' as const, accountKey });
  return {
    requests,
    next: (result) => void results.push(result),
    port: {
      async signIn(request) {
        requests.push(request);
        const result = results.shift() ?? { kind: 'closed' };
        if (result.kind !== 'signed-in') return result;
        // As bindSignedInIdentity does: refuse an identity already connected, else connect it.
        if (request.mode === 'connect' && browserAccountState(db(), key(result.identity.accountKey)) === 'connected')
          return { kind: 'already-connected', identity: result.identity };
        setBrowserAccountState(db(), key(result.identity.accountKey), 'connected', Date.now(), {
          label: result.identity.label,
          signedInAt: Date.now(),
        });
        return result;
      },
      spec: async (accountKey) => ({
        endpoint: 'ws://127.0.0.1:9/devtools/browser/fixture',
        account: key(accountKey),
        origins: { signIn: 'http://signin.microsoft.localhost:9', app: {}, siteDataDomains: [] },
      }),
      withAccountPage: async () => {
        throw new Error('unused');
      },
      state: (accountKey) => browserAccountState(db(), key(accountKey)),
    },
  };
}

let h: OutlookHarness;
let fake: FakePort;
/** A run that completed for the spec's account. */
const completed = async (spec: BackfillSpec): Promise<RunBackfillResult> => ({
  batchesProcessed: 1,
  contactsSeen: 0,
  contentSeen: 0,
  durationMs: 0,
  accountOutcomes: [
    {
      accountId: spec.kind === 'outlook-mail' ? spec.sourceAccount.id : '',
      generation: 1,
      state: 'completed',
      checkedAt: Date.now(),
    },
  ],
});
beforeEach(() => {
  let db: Db | null = null;
  fake = fakePort(() => db!);
  h = outlookHarness({ userData, browser: fake.port });
  db = h.db;
  vi.mocked(h.ctx.backfill).mockImplementation(completed);
});
afterEach(async () => {
  await h.dispose();
  for (const dir of ['connector-state', 'source-files']) rmSync(join(userData, dir), { recursive: true, force: true });
});
afterAll(() => rmSync(userData, { recursive: true, force: true }));

const specs = (): Array<Extract<BackfillSpec, { kind: 'outlook-mail' }>> =>
  vi
    .mocked(h.ctx.backfill)
    .mock.calls.map((c) => c[0])
    .filter((s): s is Extract<BackfillSpec, { kind: 'outlook-mail' }> => s.kind === 'outlook-mail');
const rows = () => h.module.statusExtras!().accounts!;

describe('Microsoft accounts through the browser sign-in (add-browser-session-sources 7.4)', () => {
  it('starts queued Outlook files while the metadata walk is still running', async () => {
    fake.next({ kind: 'signed-in', identity: who(WORK, 'me@contoso.com') });
    await h.module.connect();
    await h.settled();
    const id = rows()[0]!.id;
    const base = fixturePayload('concurrent-file', 'outlook-mail');
    if (base.source !== 'outlook-mail') throw new Error('fixture-source');
    const op = beginSourceOperation(h.db, id, 'outlook-mail-v1');
    new SourceIngestion(
      h.db,
      { 'outlook-mail': outlookMailRepository },
      { limits: { records: 100, bytes: 1_000_000 } },
    ).accept(
      {
        contractVersion: 1,
        source: 'outlook-mail',
        accountId: id,
        streamId: 'outlook-mail-v1',
        ingestionOperationId: op.ingestion_operation_id!,
        generation: op.generation,
        batchId: 'file-page',
        sequence: 0,
        checkpoint: null,
        type: 'batch',
        terminal: true,
        mutations: [
          {
            type: 'upsert',
            payload: {
              ...base,
              attachments: [
                {
                  attachmentId: 'queued-file',
                  kind: 'file',
                  filename: 'queued.pdf',
                  mimeType: 'application/pdf',
                  size: 8,
                  isInline: false,
                  contentId: null,
                  link: null,
                },
              ],
            },
          },
        ],
      },
      'available',
    );
    let release: () => void = () => {};
    vi.mocked(h.ctx.backfill).mockImplementation((spec) =>
      spec.kind === 'outlook-mail' && spec.step === 'metadata'
        ? new Promise((resolve) => {
            release = () => void completed(spec).then(resolve);
          })
        : completed(spec),
    );
    try {
      await h.module.resume!([]);
      await vi.waitFor(() => expect(specs().some((s) => s.step === 'files')).toBe(true));
      expect(h.runs.running(outlookSlot(id))).not.toBeNull();
    } finally {
      release();
      await h.settled();
    }
  });
  it('Add Microsoft account signs in in the browser and stores the address and the tenant, with no token', async () => {
    fake.next({ kind: 'signed-in', identity: who(WORK, 'me@contoso.com') });
    await h.module.connect({ backfillDays: 365 });
    await h.settled();
    expect(fake.requests).toEqual([{ provider: 'microsoft', mode: 'connect', signal: expect.any(AbortSignal) }]);
    expect(microsoftAccounts(h.db)).toMatchObject([
      { key: `${WORK}:me@contoso.com`, address: 'me@contoso.com', tenantId: WORK, type: 'work' },
    ]);
    const spec = specs()[0]!;
    expect(spec).toMatchObject({ address: 'me@contoso.com', browser: { account: { provider: 'microsoft' } } });
    expect('accessToken' in spec).toBe(false);
    expect(rows()[0]).toMatchObject({ key: `${WORK}:me@contoso.com` });
    expect(['importing', 'connected']).toContain(rows()[0]!.state);
    expect(rows()[0]!.microsoft).toEqual({ accountType: 'work', tenantDomain: 'contoso.com' });
  });

  it('the same address in 2 tenants is 2 accounts', async () => {
    fake.next({ kind: 'signed-in', identity: who(WORK, 'me@contoso.com') });
    await h.module.connect();
    fake.next({ kind: 'signed-in', identity: who(OTHER_WORK, 'me@contoso.com') });
    await h.module.connect();
    await h.settled();
    expect(
      microsoftAccounts(h.db)
        .map((a) => a.key)
        .sort(),
    ).toEqual([`${WORK}:me@contoso.com`, `${OTHER_WORK}:me@contoso.com`]);
    expect(outlookMailAccounts(h.db)).toHaveLength(2);
  });

  // The connect block states each outcome from the sign-in progress (clarify-source-connection-settings D2, task 2.6):
  // Connect writes no sentence of its own for a sign-in result.
  it('a closed window or a refused sign-in changes nothing and writes no error text', async () => {
    fake.next({ kind: 'signed-in', identity: who(MICROSOFT_CONSUMER_TENANT, 'me@outlook.com') });
    await h.module.connect();
    await h.settled();
    const before = { accounts: microsoftAccounts(h.db), dispatched: specs().length };
    fake.next({ kind: 'closed' });
    expect((await h.module.connect()).error).toBeUndefined();
    expect(browserSignInOutcome({ kind: 'closed' })).toBe('nobody-signed-in');
    for (const result of [
      { kind: 'busy' },
      { kind: 'unavailable', reason: 'not-installed' },
      { kind: 'limit', connectedLabel: 'me@outlook.com' },
      { kind: 'several-signed-in', identities: [who(WORK, 'a@contoso.com'), who(WORK, 'b@contoso.com')] },
    ] as BrowserSignInResult[]) {
      fake.next(result);
      expect((await h.module.connect()).error).toBeUndefined();
    }
    fake.next({ kind: 'signed-in', identity: who(MICROSOFT_CONSUMER_TENANT, 'me@outlook.com') });
    expect((await h.module.connect()).error).toBeUndefined();
    fake.next({ kind: 'wrong-account', identity: who(WORK, 'other@contoso.com') });
    setBrowserAccountState(h.db, { provider: 'microsoft', accountKey: before.accounts[0]!.key }, 'sign-in-needed', 1);
    expect((await h.module.connect({ accountKey: before.accounts[0]!.key })).error).toBeUndefined();
    await h.settled();
    expect(microsoftAccounts(h.db)).toEqual(before.accounts);
    expect(specs()).toHaveLength(before.dispatched);
    expect(browserAccountState(h.db, { provider: 'microsoft', accountKey: before.accounts[0]!.key })).toBe(
      'sign-in-needed',
    );
  });

  it('each account shows 1 of the 4 states, and only a connected account is checked', async () => {
    fake.next({ kind: 'signed-in', identity: who(WORK, 'me@contoso.com') });
    await h.module.connect();
    await h.settled();
    const row = rows()[0]!;
    for (const state of ['sign-in-needed', 'sign-in-again', 'needs-update'] as BrowserAccountState[]) {
      setBrowserAccountState(h.db, { provider: 'microsoft', accountKey: row.key }, state, 1);
      expect(rows()[0]!.state).toBe(state);
      const dispatched = specs().length;
      const check = await h.module.runScheduled!(row.id, getSourceConnection(h.db, row.id).generation, `k-${state}`);
      expect(check).toMatchObject({ state: 'blocked', reason: 'reconnect-required' });
      expect(specs()).toHaveLength(dispatched);
    }
    setBrowserAccountState(h.db, { provider: 'microsoft', accountKey: row.key }, 'connected', 1);
    expect(['importing', 'connected']).toContain(rows()[0]!.state);
    const check = await h.module.runScheduled!(row.id, getSourceConnection(h.db, row.id).generation, 'k-connected');
    expect(check).toMatchObject({ state: 'completed' });
  });

  // Value: protects=the recovery check of a needs-update account (add-browser-session-sources D7); fails_when=the
  // stopping source cannot run its read while the account stays needs-update, or runs outside its check run;
  // why_new=2026-12-08 D7 recovery check; seam=outlookMail runScheduled
  it('runs the scheduled check of a needs-update account only as the recovery check run of that source', async () => {
    fake.next({ kind: 'signed-in', identity: who(WORK, 'me@contoso.com') });
    await h.module.connect();
    await h.settled();
    const row = rows()[0]!;
    const account = { provider: 'microsoft' as const, accountKey: row.key };
    setBrowserAccountState(h.db, account, 'needs-update', 1);
    const generation = getSourceConnection(h.db, row.id).generation;
    const dispatched = specs().length;

    const checked = await runAsBrowserCheck(row.id, account, () =>
      h.module.runScheduled!(row.id, generation, 'k-check'),
    );

    expect(checked).toMatchObject({ state: 'completed' });
    expect(specs()).toHaveLength(dispatched + 1);
    expect(browserAccountState(h.db, account)).toBe('needs-update');
    // The check run ended: the same account refuses an ordinary scheduled check again.
    expect(await h.module.runScheduled!(row.id, generation, 'k-after')).toMatchObject({
      state: 'blocked',
      reason: 'reconnect-required',
      errorCode: 'needs-update',
    });
  });

  it('Reconnect signs the held account in again and imports from its checkpoint', async () => {
    fake.next({ kind: 'signed-in', identity: who(WORK, 'me@contoso.com') });
    await h.module.connect();
    await h.settled();
    const key = `${WORK}:me@contoso.com`;
    setBrowserAccountState(h.db, { provider: 'microsoft', accountKey: key }, 'sign-in-needed', 1);
    fake.next({ kind: 'signed-in', identity: who(WORK, 'me@contoso.com') });
    await h.module.connect({ accountKey: key });
    await h.settled();
    expect(fake.requests.at(-1)).toEqual({
      provider: 'microsoft',
      mode: 'reconnect',
      expected: { provider: 'microsoft', accountKey: key },
      signal: expect.any(AbortSignal),
    });
    expect(['importing', 'connected']).toContain(rows()[0]!.state);
  });

  it('Disconnect of 1 Microsoft account stops its sources as 1 group and the other keeps importing', async () => {
    fake.next({ kind: 'signed-in', identity: who(WORK, 'me@contoso.com') });
    await h.module.connect();
    fake.next({ kind: 'signed-in', identity: who(MICROSOFT_CONSUMER_TENANT, 'me@outlook.com') });
    await h.module.connect();
    await h.settled();
    const work = rows().find((r) => r.key.includes('contoso'))!;
    const personal = rows().find((r) => r.key.includes('outlook.com'))!;
    const ports = retentionPortsFor({ 'outlook-mail': h.module } as unknown as Record<SourceKind, SourceModule>, {
      quiesceScheduled: async () => undefined,
      async deleteRecords(source, accountId) {
        await removeInboxAccountState(h.db, accountId);
        removeSourceRecords(h.db, source, accountId);
      },
    });
    await disconnectSource(h.db, 'outlook-mail', 'keep', ports, work.id);
    expect(getSourceConnection(h.db, work.id).enabled).toBe(0);
    expect(getSourceConnection(h.db, personal.id).enabled).toBe(1);
    const dispatched = specs().length;
    const check = await h.module.runScheduled!(
      personal.id,
      getSourceConnection(h.db, personal.id).generation,
      'k-personal',
    );
    expect(check).toMatchObject({ state: 'completed' });
    expect(
      specs()
        .slice(dispatched)
        .map((s) => s.sourceAccount.id),
    ).toEqual([personal.id]);
  });

  it("cancelling an account's import pauses it and keeps its session", async () => {
    let release: () => void = () => {};
    vi.mocked(h.ctx.backfill).mockImplementationOnce(
      (spec, signal) =>
        new Promise((resolve, reject) => {
          release = () => void completed(spec).then(resolve);
          const stop = () => reject(new Error('stale-outlook-mail-request'));
          if (signal?.aborted) stop();
          else signal?.addEventListener('abort', stop, { once: true });
        }),
    );
    fake.next({ kind: 'signed-in', identity: who(WORK, 'me@contoso.com') });
    await h.module.connect();
    const row = rows()[0]!;
    expect(h.runs.running(outlookSlot(row.id))).not.toBeNull();
    h.module.cancel!(row.id);
    await h.settled();
    release();
    expect(getSourceConnection(h.db, row.id).enabled).toBe(0);
    expect(rows()[0]!.state).toBe('paused');
    expect(browserAccountState(h.db, { provider: 'microsoft', accountKey: row.key })).toBe('connected');
  });

  /**
   * A run of the mocked worker that ends with `errorCode` for the account, and records its outcome on the schedule row
   * as the real backfill does for Connect, Reimport and the launch resume (make-source-imports-resilient D10).
   */
  const failedRun = (errorCode: string) => async (spec: BackfillSpec) => {
    const result: RunBackfillResult = {
      ...(await completed(spec)),
      accountOutcomes: [
        {
          accountId: spec.kind === 'outlook-mail' ? spec.sourceAccount.id : '',
          generation: 1,
          state: 'failed',
          errorCode,
        },
      ],
    };
    recordExplicitSyncResult(h.db, spec, result, Date.now());
    return result;
  };
  /** A completed run of the mocked worker that records its outcome, as the scheduler does for a scheduled check. */
  const recordedRun = async (spec: BackfillSpec) => {
    const result = await completed(spec);
    recordExplicitSyncResult(h.db, spec, result, Date.now());
    return result;
  };

  // Value: protects=the row reads its failure from the recorded run outcome and the 1 catalog of texts, with no memory
  // of its own (make-source-imports-resilient 8.4, D10, D11); fails_when=the row keeps a failure after a later run
  // succeeded, or shows a text that is not the catalog's; why_new=make-source-imports-resilient 8.4; seam=the worker
  it('a failed import shows on its row in plain words until a later run succeeds', async () => {
    vi.mocked(h.ctx.backfill).mockImplementationOnce(failedRun('outlook-mail-unavailable'));
    fake.next({ kind: 'signed-in', identity: who(WORK, 'me@contoso.com') });
    await h.module.connect();
    await h.settled();
    expect(rows()[0]).toMatchObject({
      state: 'interrupted',
      message: 'Importing Outlook Mail stopped: Outlook did not answer. Brief tries again at the next check.',
    });
    const row = rows()[0]!;
    vi.mocked(h.ctx.backfill).mockImplementationOnce(recordedRun);
    await h.module.runScheduled!(row.id, getSourceConnection(h.db, row.id).generation, 'k-retry');
    expect(rows()[0]!.state).not.toBe('interrupted');
    expect(rows()[0]!.message).toBeUndefined();
  });

  // Value: protects=the row's failure message is the account's news only while nothing moved after it;
  // fails_when=the row keeps "interrupted" and its message while a later run of the account commits pages;
  // why_new=real app 2026-12-08: the row showed a failure for minutes while mail arrived; seam=none
  it('a failure is no longer the row’s news once the import committed a page after it', async () => {
    vi.mocked(h.ctx.backfill).mockImplementationOnce(failedRun('outlook-mail-rate-limited'));
    fake.next({ kind: 'signed-in', identity: who(WORK, 'me@contoso.com') });
    await h.module.connect();
    await h.settled();
    const row = rows()[0]!;
    expect(row).toMatchObject({
      state: 'interrupted',
      message: outlookFailureMessage('outlook-mail-rate-limited'),
    });
    // Nothing moved: the failure stays on the row. A new operation that resets the sequence does not hide it.
    h.db.prepare('UPDATE source_connections SET last_sequence=-1 WHERE account_id=?').run(row.id);
    expect(rows()[0]!.state).toBe('interrupted');
    const failedAt = h.db
      .prepare('SELECT failed_at FROM source_sync_schedule WHERE account_id=?')
      .pluck()
      .get(row.id) as number;
    h.db.prepare('UPDATE source_connections SET last_committed_at=? WHERE account_id=?').run(failedAt + 1, row.id);
    expect(rows()[0]!.state).not.toBe('interrupted');
    expect(rows()[0]!.message).toBeUndefined();
  });

  // Value: protects=a run that failed with an item code and committed nothing reads as a stopped import; fails_when=the
  // row shows nothing while the same page fails at every run; why_new=review M6 (only a SourceItemError inside the item
  // guard is set aside, so a run that failed with an item code is stuck); seam=the worker
  it('a run that failed with an item code and committed nothing stops the row until a page commits', async () => {
    vi.mocked(h.ctx.backfill).mockImplementationOnce(failedRun('outlook-mail-body-fallback'));
    fake.next({ kind: 'signed-in', identity: who(WORK, 'me@contoso.com') });
    await h.module.connect();
    await h.settled();
    const row = rows()[0]!;
    expect(row).toMatchObject({
      state: 'interrupted',
      message:
        'Importing Outlook Mail stopped: 1 message has a body that Brief cannot read. Brief tries again at the next check.',
    });
    const failedAt = h.db
      .prepare('SELECT failed_at FROM source_sync_schedule WHERE account_id=?')
      .pluck()
      .get(row.id) as number;
    h.db.prepare('UPDATE source_connections SET last_committed_at=? WHERE account_id=?').run(failedAt + 1, row.id);
    expect(rows()[0]!.state).not.toBe('interrupted');
    expect(rows()[0]!.message).toBeUndefined();
  });

  // Value: protects=an import that keeps yielding and never finishes says so on its row; fails_when=the row ends quietly
  // after the last dispatch; why_new=review S11; seam=the worker
  it('an import that did not finish after its dispatches stops the row in plain words', async () => {
    const yielded = async (spec: BackfillSpec) => {
      const result: RunBackfillResult = { ...(await completed(spec)), yielded: true };
      recordExplicitSyncResult(h.db, spec, result, Date.now());
      return result;
    };
    vi.mocked(h.ctx.backfill).mockImplementation(yielded);
    fake.next({ kind: 'signed-in', identity: who(WORK, 'me@contoso.com') });
    await h.module.connect();
    await h.settled();
    expect(vi.mocked(h.ctx.backfill).mock.calls.length).toBe(20);
    expect(rows()[0]).toMatchObject({
      state: 'interrupted',
      message:
        'Importing Outlook Mail stopped: the import did not finish after several tries. Brief tries again at the next check.',
    });
  });

  it('a run that stops for a lost session shows the session state, not a failure message', async () => {
    fake.next({ kind: 'signed-in', identity: who(WORK, 'me@contoso.com') });
    await h.module.connect();
    await h.settled();
    const row = rows()[0]!;
    vi.mocked(h.ctx.backfill).mockImplementationOnce(async () => {
      setBrowserAccountState(h.db, { provider: 'microsoft', accountKey: row.key }, 'sign-in-needed', 2);
      throw Object.assign(new Error('sign-in-needed'), { code: 'sign-in-needed' });
    });
    await expect(
      h.module.runScheduled!(row.id, getSourceConnection(h.db, row.id).generation, 'k-lost'),
    ).rejects.toThrow();
    expect(rows()[0]).toMatchObject({ state: 'sign-in-needed' });
    expect(rows()[0]!.message).toBeUndefined();
  });

  it('every failure code reads in plain words from the catalog, and an error never shows its text', () => {
    for (const code of [
      'outlook-mail-unavailable',
      'outlook-mail-rate-limited',
      'outlook-mail-invalid-response',
      'outlook-mail-request-refused',
      'outlook-mail-recovery-exhausted',
      'outlook-mail-conversation-unavailable',
      'outlook-mail-message-unavailable',
      'outlook-mail-folder-unavailable',
      'outlook-mail-message-unreadable',
      'outlook-mail-conversation-unreadable',
    ]) {
      expect(outlookFailureMessage(code)).not.toContain('something went wrong');
      expect(outlookFailureMessage(code)).not.toContain(code);
    }
    // A failure of the whole connection and a failure of a part of the mail read differently (texts of 6d1d03d9).
    expect(outlookFailureMessage('outlook-mail-unavailable')).toBe(
      'Importing Outlook Mail stopped: Outlook did not answer. Brief tries again at the next check.',
    );
    expect(outlookFailureMessage('outlook-mail-conversation-unavailable')).toBe(
      'Outlook Mail is connected. Outlook could not give 1 conversation, and Brief tries it again later.',
    );
    const secret = outlookFailureMessage(new Error('ana@private.example secret'));
    expect(secret).toMatch(/^Importing Outlook Mail stopped: /);
    expect(secret).not.toContain('ana@private.example');
  });

  it('boot resumes only the enabled accounts whose session is connected, and asks for no sign-in', async () => {
    fake.next({ kind: 'signed-in', identity: who(WORK, 'me@contoso.com') });
    await h.module.connect();
    fake.next({ kind: 'signed-in', identity: who(MICROSOFT_CONSUMER_TENANT, 'me@outlook.com') });
    await h.module.connect();
    await h.settled();
    const work = rows().find((r) => r.key.includes('contoso'))!;
    const personal = rows().find((r) => r.key.includes('outlook.com'))!;
    setBrowserAccountState(h.db, { provider: 'microsoft', accountKey: work.key }, 'sign-in-needed', 3);
    const requests = fake.requests.length;
    h = h.relaunch();
    vi.mocked(h.ctx.backfill).mockImplementation(completed);
    await h.module.resume!(['outlook-mail']);
    await h.settled();
    expect(specs().map((s) => s.sourceAccount.id)).toEqual([personal.id]);
    expect(fake.requests).toHaveLength(requests);
  });

  it('Disconnect with delete forgets the Microsoft account and keeps the other', async () => {
    fake.next({ kind: 'signed-in', identity: who(WORK, 'me@contoso.com') });
    await h.module.connect();
    fake.next({ kind: 'signed-in', identity: who(MICROSOFT_CONSUMER_TENANT, 'me@outlook.com') });
    await h.module.connect();
    await h.settled();
    const work = rows().find((r) => r.key.includes('contoso'))!;
    const personal = rows().find((r) => r.key.includes('outlook.com'))!;
    const ports = retentionPortsFor({ 'outlook-mail': h.module } as unknown as Record<SourceKind, SourceModule>, {
      quiesceScheduled: async () => undefined,
      async deleteRecords(source, accountId) {
        await removeInboxAccountState(h.db, accountId);
        removeSourceRecords(h.db, source, accountId);
      },
    });
    await disconnectSource(h.db, 'outlook-mail', 'delete', ports, work.id);
    expect(microsoftAccount(h.db, work.key)).toBeNull();
    expect(microsoftAccount(h.db, personal.key)).not.toBeNull();
    expect(getSourceConnection(h.db, personal.id).enabled).toBe(1);
  });
});
