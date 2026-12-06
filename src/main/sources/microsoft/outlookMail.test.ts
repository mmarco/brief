import { denyOwnedDirectoryWrite } from '../../../../tests/fixtures/file-read-denial';
/**
 * Outlook Mail in main (add-microsoft-outlook-mail): two-step sign-in, consent states stored per account and source
 * and never retried by Brief, explicit imports, boot resume, scheduled checks and status rows. Microsoft's side is
 * the dev fixture; the worker is the real driver run in process.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const userData = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { join } = require('node:path') as typeof import('node:path');
  return mkdtempSync(join(tmpdir(), 'brief-outlook-userdata-'));
});
vi.mock('electron', () => ({
  app: { getPath: () => userData, isPackaged: true, getLocaleCountryCode: () => 'US', getAppPath: () => '/app' },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: { openExternal: async () => undefined },
}));

import {
  MICROSOFT_ADMIN_APPROVAL_TEXT,
  MICROSOFT_NOT_BUILT_IN,
  MICROSOFT_SIGN_IN_ADMIN_TEXT,
  MICROSOFT_UNAVAILABLE,
  type OutlookFixtureMode,
} from '../../../shared/web/microsoft';
import { OutlookGraphError } from '../../../connectors/outlook-mail/graph-client';
import { getSourceConnection } from '../../../db/source/sourceAccounts';
import { microsoftConsent } from '../../../db/microsoft/microsoftAccounts';
import { MicrosoftAuthError } from '../../microsoft/authPort';
import { loadMicrosoftCache, saveMicrosoftCache, type MicrosoftCipher } from '../../microsoft/credentialStore';
import { createDevFixtures } from '../../devFixtures';
import { installDevFixtures } from '../../devFixturePort';
import { microsoftClientId, outlookMailFixtureMode } from './connection';
import { outlookFailureMessage } from './outlookMail';
import { outlookHarness, type OutlookHarness } from './testing/harness';

const harnesses: OutlookHarness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.dispose();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const dir of ['connector-state', 'source-files']) rmSync(join(userData, dir), { recursive: true, force: true });
});
afterAll(() => {
  rmSync(userData, { recursive: true, force: true });
});

function harness(o: { mode: OutlookFixtureMode | null; clientId?: string | null; blockSignIn?: boolean }) {
  const h = track(outlookHarness({ userData, ...o }));
  const relaunch = h.relaunch;
  h.relaunch = () => track(relaunch());
  return h;
}
function track(h: OutlookHarness): OutlookHarness {
  harnesses.push(h);
  return h;
}

describe('the Outlook fixture switch in main', () => {
  it('reads BRIEF_OUTLOOK_MAIL_FIXTURE exactly as the dev fixtures do: anything but its three is off', () => {
    installDevFixtures(createDevFixtures({ BRIEF_OUTLOOK_MAIL_FIXTURE: 'foo' } as NodeJS.ProcessEnv));
    vi.stubEnv('BRIEF_MICROSOFT_CLIENT_ID', '');
    try {
      expect(outlookMailFixtureMode()).toBeNull();
      expect(microsoftClientId()).toBeNull();
      installDevFixtures(createDevFixtures({ BRIEF_OUTLOOK_MAIL_FIXTURE: '1' } as NodeJS.ProcessEnv));
      expect(outlookMailFixtureMode()).toBe('default');
      expect(microsoftClientId()).toBe('fixture-microsoft-client');
    } finally {
      installDevFixtures(null);
    }
  });
});

describe('Outlook Mail source module', () => {
  it('without a client id, Microsoft is unavailable and nothing is asked', async () => {
    // This file's Electron mock is a packaged app, so the text is the packaged build's (self-contained-mac-install D2).
    const h = harness({ mode: null, clientId: null });
    const row = await h.module.connect({ backfillDays: 90 });
    expect(row).toMatchObject({ status: 'not-connected', error: MICROSOFT_NOT_BUILT_IN });
    expect(h.authCalls).toEqual([]);
  });

  it('without a client id in the dev bundle, keeps the dev text', async () => {
    vi.stubEnv('BRIEF_DEV_PROJECT_DIR', '/repo');
    const h = harness({ mode: null, clientId: null });
    const row = await h.module.connect({ backfillDays: 90 });
    expect(row).toMatchObject({ status: 'not-connected', error: MICROSOFT_UNAVAILABLE });
    expect(h.authCalls).toEqual([]);
  });

  it('adds the personal account, asks for mail, imports it and starts files', async () => {
    const h = harness({ mode: 'default' });
    await h.module.connect({ backfillDays: 365 });
    await h.settled();
    const [row] = h.module.statusExtras!().accounts!;
    expect(row).toMatchObject({
      key: expect.stringContaining('fixture-user@outlook.com'),
      state: 'connected',
      count: 6,
      microsoft: { accountType: 'personal', tenantDomain: null },
      settingsUrl: 'https://account.live.com/consent/Manage',
    });
    // The first request is the sign-in basics alone (D134).
    expect(h.authCalls[0]).toMatchObject({ prompt: 'select_account' });
    expect(h.authCalls[0]!.scopes.some((s) => s.endsWith('/Mail.Read'))).toBe(false);
    expect(h.backfills().map((s) => (s.kind === 'outlook-mail' ? s.step : null))).toContain('metadata');
  });

  it('a work tenant that requires approval for mail holds the account and shows the state; nothing is retried', async () => {
    const h = harness({ mode: 'admin-approval' });
    await h.module.connect({ backfillDays: 365 }); // personal
    await h.module.connect({ backfillDays: 365 }); // work: sign-in OK, Mail.Read refused
    await h.settled();
    const work = h.module.statusExtras!().accounts!.find((a) => a.key.includes('contoso'))!;
    expect(work).toMatchObject({
      state: 'admin-approval-needed',
      message: MICROSOFT_ADMIN_APPROVAL_TEXT,
      microsoft: { accountType: 'work', tenantDomain: 'contoso.example' },
      settingsUrl: 'https://myapps.microsoft.com',
    });
    // Try again works on this row although Brief holds no source account for it yet.
    expect(work.id).toBe('');
    expect(h.outlook.approvalLink(work.key)).toContain('/11111111-1111-1111-1111-111111111111/v2.0/adminconsent');
    const calls = h.authCalls.length;
    await h.module.resume!([]);
    expect(await h.module.runScheduled!(work.id || 'none', 1, 'outlook-mail:none')).toMatchObject({
      state: 'blocked',
      errorCode: 'microsoft-consent-required',
    });
    expect(h.authCalls.length).toBe(calls);
  });

  /** Personal granted and imported; work held with mail needing admin approval. */
  async function approvalPending(h: OutlookHarness) {
    await h.module.connect({});
    await h.module.connect({});
    await h.settled();
    const rows = h.module.statusExtras!().accounts!;
    const work = rows.find((a) => a.key.includes('contoso'))!;
    const personal = rows.find((a) => a.key.includes('outlook.com'))!;
    expect(personal).toMatchObject({ state: 'connected', count: 6 });
    return {
      work,
      personal,
      before: { interactive: h.authCalls.length, silent: h.silentCalls.length, backfills: h.backfills().length },
    };
  }

  it("Try again (connect with accountKey) after approval completes that account's consent silently", async () => {
    const h = harness({ mode: 'admin-approval' });
    const { work, personal, before } = await approvalPending(h);
    h.setMode('default'); // the administrator approved
    await h.module.connect({ accountKey: work.key });
    await h.settled();
    expect(h.authCalls.slice(before.interactive)).toEqual([]);
    expect(h.silentCalls.slice(before.silent)).toContain(
      `fixture-work@contoso.example.${'11111111-1111-1111-1111-111111111111'}`,
    );
    expect(h.module.statusExtras!().accounts!.find((a) => a.key === work.key)).toMatchObject({
      state: 'connected',
      count: 1,
    });
    // The personal account is untouched and was not dispatched again.
    expect(h.module.statusExtras!().accounts!.find((a) => a.key === personal.key)).toMatchObject({
      state: 'connected',
      count: 6,
    });
    const dispatched = h.backfills().slice(before.backfills);
    expect(dispatched.length).toBeGreaterThan(0);
    expect(dispatched.every((s) => s.kind === 'outlook-mail' && s.address === 'fixture-work@contoso.example')).toBe(
      true,
    );
  });

  it("Try again asks for that account's consent alone when the silent grant still fails", async () => {
    const h = harness({ mode: 'admin-approval' });
    const { work, personal, before } = await approvalPending(h);
    h.setMode('default');
    h.failSilent(work.key, new MicrosoftAuthError('AADSTS65001', null, 'invalid_grant'));
    await h.module.connect({ accountKey: work.key });
    await h.settled();
    const asked = h.authCalls.slice(before.interactive);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ loginHint: 'fixture-work@contoso.example', prompt: 'consent' });
    expect(asked[0]!.scopes.some((s) => s.endsWith('/Mail.Read'))).toBe(true);
    expect(asked.some((c) => c.prompt === 'select_account')).toBe(false);
    expect(h.module.statusExtras!().accounts!.find((a) => a.key === work.key)).toMatchObject({
      state: 'connected',
      count: 1,
    });
    expect(h.module.statusExtras!().accounts!.find((a) => a.key === personal.key)).toMatchObject({
      state: 'connected',
      count: 6,
    });
    expect(
      h
        .backfills()
        .slice(before.backfills)
        .some((s) => s.kind === 'outlook-mail' && s.address === 'fixture-user@outlook.com'),
    ).toBe(false);
  });

  it('a refused refresh marks only that account reconnect-needed and blocks its scheduled check', async () => {
    const h = harness({ mode: 'default' });
    await h.module.connect({});
    await h.settled();
    const [row] = h.module.statusExtras!().accounts!;
    h.revoke(row!.key);
    expect(await h.module.runScheduled!(row!.id, 1, `outlook-mail:${row!.id}`)).toMatchObject({
      state: 'blocked',
      reason: 'reconnect-required',
    });
    expect(h.module.statusExtras!().accounts![0]).toMatchObject({ state: 'reconnect-needed', count: 6 });
    expect(h.db.prepare("SELECT count(*) n FROM source_records WHERE state='live'").get()).toEqual({ n: 6 });
    // From now on its checks ask Microsoft nothing until the user reconnects (D135).
    const silent = h.silentCalls.length;
    expect(await h.module.runScheduled!(row!.id, 1, `outlook-mail:${row!.id}`)).toMatchObject({
      state: 'blocked',
      errorCode: 'microsoft-consent-required',
    });
    expect(h.silentCalls.length).toBe(silent);
  });

  it("cancelling an account's import pauses it and keeps its credential and records", async () => {
    const h = harness({ mode: 'default' });
    await h.module.connect({});
    await h.settled();
    const [row] = h.module.statusExtras!().accounts!;
    h.module.cancel!(row!.id);
    expect(h.module.statusExtras!().accounts![0]).toMatchObject({ state: 'paused', count: 6 });
    expect(h.credentialExists(row!.key)).toBe(true);
  });

  it('a tenant that blocks sign-in adds no account and offers the organizations link', async () => {
    const h = harness({ mode: 'default', blockSignIn: true });
    const status = await h.module.connect({});
    expect(status.error).toBe(MICROSOFT_SIGN_IN_ADMIN_TEXT);
    expect(h.module.statusExtras!().accounts).toEqual([]);
    expect(h.outlook.approvalLink(null)).toContain('/organizations/v2.0/adminconsent');
  });

  it('cancel during sign-in leaves everything unchanged', async () => {
    const h = harness({ mode: 'oauth-pending' });
    const pending = h.module.connect({});
    h.module.cancel!();
    await expect(pending).resolves.toMatchObject({ status: 'not-connected' });
    expect(h.module.statusExtras!().accounts).toEqual([]);
  });

  it('cancel of a running import stops its walk and pauses that account with its credential and committed records', async () => {
    const h = harness({ mode: 'default' });
    await h.module.connect({});
    const [row] = h.module.statusExtras!().accounts!;
    const committed = (): number =>
      (h.db.prepare('SELECT count(*) n FROM outlook_mail_messages WHERE account_id=?').get(row!.id) as { n: number }).n;
    for (let i = 0; i < 500 && committed() === 0; i++) await new Promise((r) => setTimeout(r, 5));
    expect(h.runs.running(`outlook-mail:${row!.id}`)).not.toBeNull(); // the walk is still running
    h.module.cancel!(row!.id);
    await h.settled();
    const kept = committed();
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(6); // the walk stopped before its end
    expect(h.module.statusExtras!().accounts![0]).toMatchObject({ state: 'paused' });
    expect(h.credentialExists(row!.key)).toBe(true);
    expect(getSourceConnection(h.db, row!.id).enabled).toBeFalsy();
  });

  it('a failed import shows on its row with what failed and how to recover, until a later run succeeds', async () => {
    const h = harness({ mode: 'default' });
    h.failBackfills(new OutlookGraphError('outlook-mail-unavailable', 503, null));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await h.module.connect({});
    await h.settled();
    // The log carries the code and where it came from, never an address or a token.
    expect(warn).toHaveBeenCalledWith(
      '[outlook-mail] import paused:',
      expect.stringMatching(/^outlook-mail-unavailable /),
    );
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/fixture-user@outlook\.com|fixture-at:/);
    const [row] = h.module.statusExtras!().accounts!;
    expect(row).toMatchObject({ state: 'interrupted' });
    expect(row!.message).toMatch(/Outlook was unavailable/);
    expect(row!.message).toMatch(/next check/);
    const generation = getSourceConnection(h.db, row!.id).generation;
    expect(await h.module.runScheduled!(row!.id, generation, `outlook-mail:${row!.id}`)).toMatchObject({
      state: 'completed',
    });
    await h.settled();
    expect(h.module.statusExtras!().accounts![0]).toMatchObject({ state: 'connected', count: 6 });
    expect(h.module.statusExtras!().accounts![0]!.message).toBeUndefined();
  });

  it('a mailbox Graph will not serve (404) shows on the row in plain words, never the error text', async () => {
    const h = harness({ mode: 'default' });
    h.failBackfills(new OutlookGraphError('outlook-mail-invalid-response', 404, null));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await h.module.connect({});
    await h.settled();
    const [row] = h.module.statusExtras!().accounts!;
    expect(row).toMatchObject({ state: 'interrupted' });
    expect(row!.message).toMatch(/mailbox/);
    expect(row!.message).not.toMatch(/outlook-mail-invalid-response/);
  });

  it('a scheduled check that fails is shown on the row and rethrown for the scheduler', async () => {
    const h = harness({ mode: 'default' });
    await h.module.connect({});
    await h.settled();
    const [row] = h.module.statusExtras!().accounts!;
    h.failBackfills(new OutlookGraphError('outlook-mail-unavailable', 503, null));
    await expect(h.module.runScheduled!(row!.id, 1, `outlook-mail:${row!.id}`)).rejects.toMatchObject({
      code: 'outlook-mail-unavailable',
    });
    expect(h.module.statusExtras!().accounts![0]).toMatchObject({ state: 'interrupted', count: 6 });
  });

  it('a server error while renewing the token is transient: consent is unchanged and the row says so', async () => {
    const h = harness({ mode: 'default' });
    await h.module.connect({});
    await h.settled();
    const [row] = h.module.statusExtras!().accounts!;
    h.failSilent(row!.key, new MicrosoftAuthError('server_error'));
    await expect(h.module.runScheduled!(row!.id, 1, `outlook-mail:${row!.id}`)).rejects.toBeInstanceOf(
      MicrosoftAuthError,
    );
    expect(microsoftConsent(h.db, row!.key, 'outlook-mail')).toBe('granted');
    expect(h.module.statusExtras!().accounts![0]).toMatchObject({ state: 'interrupted' });
  });

  // R1-I1: a Graph 401 on a token that had not expired is not expiry. One forced renewal; a second 401 is
  // Reconnect needed and is never retried automatically.
  const rejected = (): OutlookGraphError => new OutlookGraphError('outlook-mail-token-rejected', 401, null);

  it('a scheduled check whose token Microsoft rejects renews it once with a forced refresh, then succeeds', async () => {
    const h = harness({ mode: 'default' });
    await h.module.connect({});
    await h.settled();
    const [row] = h.module.statusExtras!().accounts!;
    const forced = h.forcedRefreshes.length;
    h.failBackfills(rejected(), 1);
    const generation = getSourceConnection(h.db, row!.id).generation;
    expect(await h.module.runScheduled!(row!.id, generation, `outlook-mail:${row!.id}`)).toMatchObject({
      state: 'completed',
    });
    expect(h.forcedRefreshes.length).toBe(forced + 1);
    expect(microsoftConsent(h.db, row!.key, 'outlook-mail')).toBe('granted');
    await h.settled();
    expect(h.module.statusExtras!().accounts![0]).toMatchObject({ state: 'connected' });
  });

  it('a second rejection after the forced refresh is Reconnect needed, and later checks ask Microsoft nothing', async () => {
    const h = harness({ mode: 'default' });
    await h.module.connect({});
    await h.settled();
    const [row] = h.module.statusExtras!().accounts!;
    h.failBackfills(rejected(), 2);
    const dispatches = h.backfills().length;
    expect(await h.module.runScheduled!(row!.id, 1, `outlook-mail:${row!.id}`)).toMatchObject({
      state: 'blocked',
      reason: 'reconnect-required',
      errorCode: 'outlook-mail-credential-rejected',
    });
    // Two dispatches: the first token, and the one forced refresh. Never a third.
    expect(h.backfills().length).toBe(dispatches + 2);
    expect(microsoftConsent(h.db, row!.key, 'outlook-mail')).toBe('reconnect-needed');
    expect(h.module.statusExtras!().accounts![0]).toMatchObject({ state: 'reconnect-needed', count: 6 });
    const silent = h.silentCalls.length;
    expect(await h.module.runScheduled!(row!.id, 1, `outlook-mail:${row!.id}`)).toMatchObject({
      state: 'blocked',
      errorCode: 'microsoft-consent-required',
    });
    expect(h.silentCalls.length).toBe(silent);
  });

  it('an explicit import whose token is rejected twice never reports Connected', async () => {
    const h = harness({ mode: 'default' });
    h.failBackfills(rejected(), 2);
    await h.module.connect({});
    await h.settled();
    const [row] = h.module.statusExtras!().accounts!;
    expect(row).toMatchObject({ state: 'reconnect-needed' });
    expect(microsoftConsent(h.db, row!.key, 'outlook-mail')).toBe('reconnect-needed');
    expect(h.forcedRefreshes.length).toBe(1);
    expect(h.backfills().filter((s) => s.kind === 'outlook-mail' && s.step === 'metadata')).toHaveLength(2);
  });

  it('an explicit import whose walk keeps yielding records a failure instead of reporting success', async () => {
    const h = harness({ mode: 'default' });
    vi.mocked(h.ctx.backfill).mockImplementation(async (spec) => ({
      batchesProcessed: 0,
      contactsSeen: 0,
      contentSeen: 0,
      durationMs: 0,
      yielded: true,
      accountOutcomes: [
        {
          accountId: spec.kind === 'outlook-mail' ? spec.sourceAccount.id : '',
          generation: spec.kind === 'outlook-mail' ? spec.sourceAccount.generation : 0,
          state: 'yielded',
        },
      ],
    }));
    await h.module.connect({});
    await h.settled();
    const [row] = h.module.statusExtras!().accounts!;
    expect(row).toMatchObject({ state: 'interrupted' });
    expect(row!.message).toMatch(/Importing Outlook Mail stopped/);
    // No file drain starts after renewals that never finished the walk.
    expect(vi.mocked(h.ctx.backfill).mock.calls.some(([s]) => s.kind === 'outlook-mail' && s.step === 'files')).toBe(
      false,
    );
  });

  it('every failure code reads in plain words on the row', () => {
    for (const code of [
      'outlook-mail-credential-rejected',
      'outlook-mail-delta-expired',
      'outlook-mail-recovery-exhausted',
      'outlook-mail-token-expired',
      'outlook-mail-token-rejected',
    ])
      expect(outlookFailureMessage(code)).not.toMatch(/something went wrong/);
  });

  // R1-I2: only D135's known refusals are recorded as a consent state; a transient failure during Reconnect leaves
  // a granted account granted and reads as a failed sign-in.
  it.each([
    ['server_error', new MicrosoftAuthError('server_error')],
    ['temporarily_unavailable', new MicrosoftAuthError('temporarily_unavailable')],
    ['a network failure', new MicrosoftAuthError('network_error')],
  ])('a %s during Reconnect leaves a granted account granted', async (_name, error) => {
    const h = harness({ mode: 'default' });
    await h.module.connect({});
    await h.settled();
    const [row] = h.module.statusExtras!().accounts!;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    h.failSilent(row!.key, new MicrosoftAuthError('server_error'));
    h.failInteractive(error);
    const status = await h.module.connect({ accountKey: row!.key });
    expect(status.error).toBe('Microsoft sign-in failed. Try again.');
    expect(microsoftConsent(h.db, row!.key, 'outlook-mail')).toBe('granted');
    // The account's checks go on: nothing turned it off.
    const generation = getSourceConnection(h.db, row!.id).generation;
    expect(await h.module.runScheduled!(row!.id, generation, `outlook-mail:${row!.id}`)).toMatchObject({
      state: 'completed',
    });
  });

  it('a known refusal during Reconnect is still recorded (D135)', async () => {
    const h = harness({ mode: 'default' });
    await h.module.connect({});
    await h.settled();
    const [row] = h.module.statusExtras!().accounts!;
    h.failSilent(row!.key, new MicrosoftAuthError('server_error'));
    h.failInteractive(new MicrosoftAuthError('access_denied'));
    await h.module.connect({ accountKey: row!.key });
    expect(microsoftConsent(h.db, row!.key, 'outlook-mail')).toBe('permission-missing');
  });

  it('boot skips an enabled account whose consent is reconnect-needed', async () => {
    const h = harness({ mode: 'default' });
    await h.module.connect({});
    await h.settled();
    const [row] = h.module.statusExtras!().accounts!;
    h.revoke(row!.key);
    await h.module.runScheduled!(row!.id, 1, `outlook-mail:${row!.id}`);
    expect(getSourceConnection(h.db, row!.id).enabled).toBeTruthy();
    const silent = h.silentCalls.length;
    const again = h.relaunch();
    await again.module.resume!([]);
    expect(again.backfills()).toEqual([]);
    expect(again.silentCalls.length).toBe(silent);
  });

  it('boot resumes only enabled, granted accounts', async () => {
    const h = harness({ mode: 'default' });
    await h.module.connect({});
    await h.settled();
    const again = h.relaunch();
    await again.module.resume!([]);
    expect(again.backfills()).toHaveLength(1);
  });

  it('boot skips an account whose mail is not granted, and asks Microsoft nothing for it', async () => {
    const h = harness({ mode: 'admin-approval' });
    await h.module.connect({}); // personal: granted
    await h.module.connect({}); // work: needs admin approval
    await h.settled();
    const calls = h.authCalls.length;
    const again = h.relaunch();
    await again.module.resume!([]);
    expect(again.backfills().map((s) => (s.kind === 'outlook-mail' ? s.address : null))).toEqual([
      'fixture-user@outlook.com',
    ]);
    expect(again.authCalls.length).toBe(calls);
  });

  it('Disconnect forgets the credential; deleting the data also forgets the account and its window', async () => {
    const h = harness({ mode: 'default' });
    await h.module.connect({});
    await h.settled();
    const [row] = h.module.statusExtras!().accounts!;
    const scope = { accountIds: [row!.id], allAccounts: false, accountKeys: [row!.key] };
    await h.module.retention.release('keep', false, scope);
    expect(h.credentialExists(row!.key)).toBe(false);
    expect(h.module.statusExtras!().accounts).toHaveLength(1);
    await h.module.retention.release('delete', false, scope);
    expect(h.module.statusExtras!().accounts).toEqual([]);
  });

  // Value: protects=a Retry in Content starts that account's file drain (add-microsoft-outlook-mail 10.3), and only for an account whose mail is granted; fails_when=the Outlook retry trigger is missing (the re-queued file waits for the next scheduled check) or it dispatches for a refused account; why_new=no Outlook retry trigger existed; seam=the in-process worker
  it("Retry starts that account's file downloads, and nothing for an account whose consent was refused", async () => {
    const h = harness({ mode: 'default' });
    await h.module.connect({});
    await h.settled();
    const [row] = h.module.statusExtras!().accounts!;
    const file = h.db
      .prepare(
        "SELECT d.attachment_id FROM outlook_mail_attachment_downloads d JOIN outlook_mail_attachments a ON a.id=d.attachment_id WHERE d.account_id=? AND d.state='downloaded' AND a.kind<>'reference' LIMIT 1",
      )
      .pluck()
      .get(row!.id) as string;
    expect(file).toBeTruthy();
    const queue = () =>
      h.db
        .prepare(
          "UPDATE outlook_mail_attachment_downloads SET state='pending',relative_path=NULL,byte_count=NULL,digest=NULL WHERE attachment_id=?",
        )
        .run(file);
    const state = () =>
      h.db.prepare('SELECT state FROM outlook_mail_attachment_downloads WHERE attachment_id=?').pluck().get(file);
    const fileSpecs = () => h.backfills().filter((s) => s.kind === 'outlook-mail' && s.step === 'files').length;
    queue();
    const before = fileSpecs();
    h.outlook.retryFiles(row!.id);
    await h.settled();
    expect(fileSpecs()).toBeGreaterThan(before);
    expect(h.backfills().at(-1)).toMatchObject({ kind: 'outlook-mail', step: 'files', sourceAccount: { id: row!.id } });
    expect(state()).toBe('downloaded');
    // A refused account starts nothing: its consent is not granted, and Brief asks Microsoft nothing for it (D135).
    h.revoke(row!.key);
    expect(await h.module.runScheduled!(row!.id, 1, `outlook-mail:${row!.id}`)).toMatchObject({ state: 'blocked' });
    queue();
    const after = h.backfills().length;
    h.outlook.retryFiles(row!.id);
    await h.settled();
    expect(h.backfills().length).toBe(after);
    expect(state()).toBe('pending');
  });
});

describe('a Microsoft token cache is saved only after its account row commits (D136)', () => {
  const plain: MicrosoftCipher = { encrypt: async (t) => Buffer.from(t), decrypt: async (b) => b.toString() };
  const stateDir = (): string => join(userData, 'connector-state');
  /** Every write to microsoft_accounts fails, as a commit refused by the database would. */
  const refuseAccountRows = (h: OutlookHarness): void => {
    h.db
      .exec(`CREATE TRIGGER test_refuse_insert BEFORE INSERT ON microsoft_accounts BEGIN SELECT RAISE(ABORT,'refused'); END;
      CREATE TRIGGER test_refuse_update BEFORE UPDATE ON microsoft_accounts BEGIN SELECT RAISE(ABORT,'refused'); END;`);
  };

  it('a new account whose row does not commit keeps no credential', async () => {
    const h = harness({ mode: 'default' });
    refuseAccountRows(h);
    const row = await h.module.connect({});
    await h.settled();
    expect(row.error).toBe('Microsoft sign-in failed. Try again.');
    expect(h.db.prepare('SELECT count(*) FROM microsoft_accounts').pluck().get()).toBe(0);
    expect(h.authCalls).toHaveLength(1);
    expect(h.credentialExists('9188040d-6c67-4c5b-b112-36a304b66dad:fixture-user@outlook.com')).toBe(false);
    expect(h.module.statusExtras!().accounts).toEqual([]);
  });

  it('a cache save that fails after the row commits reads Permission missing, and Connect recovers it', async () => {
    const h = harness({ mode: 'default' });
    // The credential folder refuses writes, so the save after the commit fails (the write is temp-then-rename).
    const credentials = join(stateDir(), 'microsoft-accounts');
    mkdirSync(credentials, { recursive: true });
    const restoreWrites = denyOwnedDirectoryWrite(credentials);
    let row;
    try {
      row = await h.module.connect({});
      await h.settled();
    } finally {
      restoreWrites();
    }
    expect(row.error).toBe('Microsoft sign-in failed. Try again.');
    const [account] = h.module.statusExtras!().accounts!;
    expect(account).toMatchObject({ id: '', state: 'scope-missing', message: 'Permission missing' });
    expect(h.credentialExists(account!.key)).toBe(false);
    await h.module.connect({ accountKey: account!.key });
    await h.settled();
    expect(h.authCalls.at(-1)).toMatchObject({ prompt: 'consent', loginHint: 'fixture-user@outlook.com' });
    expect(h.credentialExists(account!.key)).toBe(true);
    expect(h.module.statusExtras!().accounts!).toEqual([
      expect.objectContaining({ key: account!.key, state: 'connected', count: 6 }),
    ]);
  });

  it("a scope upgrade whose row does not commit keeps the account's previous credential", async () => {
    const h = harness({ mode: 'admin-approval' });
    await h.module.connect({});
    await h.module.connect({});
    await h.settled();
    const work = h.module.statusExtras!().accounts!.find((a) => a.key.includes('contoso'))!;
    expect(work.state).toBe('admin-approval-needed');
    // The held credential, marked so a replacement would show.
    await saveMicrosoftCache(stateDir(), plain, work.key, 'fixture-cache:fixture-work@contoso.example#held');
    h.setMode('default');
    h.failSilent(work.key, new MicrosoftAuthError('AADSTS65001', null, 'invalid_grant'));
    refuseAccountRows(h);
    const asked = h.authCalls.length;
    await h.module.connect({ accountKey: work.key });
    await h.settled();
    expect(h.authCalls.slice(asked)).toEqual([expect.objectContaining({ prompt: 'consent' })]);
    expect(await loadMicrosoftCache(stateDir(), plain, work.key)).toBe(
      'fixture-cache:fixture-work@contoso.example#held',
    );
    expect(microsoftConsent(h.db, work.key, 'outlook-mail')).toBe('admin-approval-needed');
  });
});
