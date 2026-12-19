/**
 * Add Slack workspace on the browser path (add-browser-session-sources task 8.7): the visible browser sign-in, the
 * team and user identity, and the picker before any history read.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { rmSync } from 'node:fs';
import * as slackFiles from '../../../db/slack/slackFiles';
import { join } from 'node:path';

const userData = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { join } = require('node:path') as typeof import('node:path');
  return mkdtempSync(join(tmpdir(), 'brief-slack-browser-userdata-'));
});
vi.mock('electron', () => ({
  app: { getPath: () => userData, isPackaged: true, getLocaleCountryCode: () => 'US', getAppPath: () => '/app' },
}));

import { markSlackRead, slackAccount, slackAccountKey, slackAccounts } from '../../../db/slack/slackAccounts';
import { getSourceConnection } from '../../../db/source/sourceAccounts';
import { browserSignInOutcome, type BrowserSignInResult } from '../../browser-session/signIn';
import type { BackfillSpec, RunBackfillResult } from '../../workers/backfill-protocol';
import { ACME_KEY as ACME, signedIn, slackHarness, type SlackHarness } from './testing/moduleHarness';

const NOW = Math.floor(Date.now() / 86_400_000) * 86_400_000;
const harnesses: SlackHarness[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const h of harnesses.splice(0)) h.dispose();
  rmSync(join(userData, 'connector-state'), { recursive: true, force: true });
});
afterAll(() => rmSync(userData, { recursive: true, force: true }));

/** The harness, whose browser sign-in answers `next`, and a log of the runs it asked for. */
function browserHarness(next: () => BrowserSignInResult) {
  const h = slackHarness({ userData, now: NOW });
  harnesses.push(h);
  h.browser.next = next;
  const runs: BackfillSpec[] = [];
  h.backfill.mockImplementation(async (spec: BackfillSpec): Promise<RunBackfillResult> => {
    runs.push(spec);
    return { batchesProcessed: 0, contentSeen: 0, contactsSeen: 0, durationMs: 0 };
  });
  return { h, source: h.source, requests: h.browser.requests, runs, states: h.browser.states };
}

describe('Add Slack workspace on the browser path (task 8.7)', () => {
  it('starts held files while a selected workspace check is running', async () => {
    const b = browserHarness(() => signedIn());
    await b.source.module.connect({});
    const id = slackAccounts(b.h.db)[0]!.id;
    markSlackRead(b.h.db, id, 'catalog', NOW);
    const pending = vi.spyOn(slackFiles, 'pendingSlackFile').mockReturnValue({ id: 'held-file' } as never);
    let release: () => void = () => {};
    b.h.backfill.mockImplementation((spec: BackfillSpec) => {
      b.runs.push(spec);
      return spec.kind === 'slack' && spec.step === 'check'
        ? new Promise((resolve) => {
            release = () => resolve({ batchesProcessed: 0, contentSeen: 0, contactsSeen: 0, durationMs: 0 });
          })
        : Promise.resolve({ batchesProcessed: 0, contentSeen: 0, contactsSeen: 0, durationMs: 0 });
    });
    try {
      b.source.setSelection(id, [{ conversationId: 'C2001', selected: true }]);
      await vi.waitFor(() => expect(b.runs.some((s) => s.kind === 'slack' && s.step === 'files')).toBe(true));
      expect(b.runs.some((s) => s.kind === 'slack' && s.step === 'check')).toBe(true);
    } finally {
      release();
      pending.mockRestore();
      await b.h.idle();
    }
  });
  it('signs in in the browser, stores the team and user, and reads only the catalog before the picker opens', async () => {
    const b = browserHarness(() => signedIn());
    await b.source.module.connect({});
    expect(b.requests).toEqual([{ provider: 'slack', mode: 'connect', signal: expect.any(AbortSignal) }]);
    const [account] = slackAccounts(b.h.db);
    expect(account?.account_key).toBe(ACME);
    expect(slackAccount(b.h.db, account!.id)).toMatchObject({ team_id: 'T0001', user_id: 'U0001', team_name: 'Acme' });
    expect(getSourceConnection(b.h.db, account!.id).enabled).toBe(1);
    // The catalog read runs on the browser path, and it is the only run: no history before the picker is saved.
    expect(b.runs.map((s) => (s.kind === 'slack' ? [s.step, s.browser.account.accountKey] : null))).toEqual([
      ['catalog', ACME],
    ]);
    expect(b.h.events.map((e) => e.state)).toEqual(['opened', 'verifying', 'done']);
    expect(b.h.events.at(-1)).toMatchObject({ state: 'done', workspace: 'Acme', accountId: account!.id });
  });

  it('projects the browser account state into the Settings account row', async () => {
    const b = browserHarness(() => signedIn());
    await b.source.module.connect({});
    b.states.set(ACME, 'needs-update');
    expect(b.h.rows()).toEqual([[ACME, 'needs-update', null]]);
    b.states.set(ACME, 'sign-in-needed');
    expect(b.h.rows()).toEqual([[ACME, 'sign-in-needed', null]]);
    b.states.delete(ACME);
    expect(b.h.rows()).toEqual([[ACME, 'sign-in-needed', null]]);
  });

  it('a second workspace is a second account; saving its picker starts its import', async () => {
    const results: BrowserSignInResult[] = [signedIn(), signedIn('T0002', 'U0009', 'Other')];
    const b = browserHarness(() => results.shift()!);
    await b.source.module.connect({});
    await b.source.module.connect({});
    const accounts = slackAccounts(b.h.db);
    expect(accounts.map((a) => a.account_key).sort()).toEqual([ACME, slackAccountKey('T0002', 'U0009')].sort());
    expect(b.runs.filter((s) => s.kind === 'slack' && s.step !== 'catalog')).toEqual([]);
    const other = accounts.find((a) => a.account_key !== ACME)!;
    markSlackRead(b.h.db, other.id, 'catalog', NOW);
    b.source.setSelection(other.id, [{ conversationId: 'C2001', selected: true }]);
    await b.h.idle();
    expect(b.runs.some((s) => s.kind === 'slack' && s.step === 'check' && s.sourceAccount.id === other.id)).toBe(true);
  });

  it('site data alone connects nothing, and a closed window changes nothing', async () => {
    const b = browserHarness(() => ({ kind: 'closed' }));
    // Slack's site data is signed in (an earlier session), but the user chose nothing.
    b.states.set(ACME, 'connected');
    expect(slackAccounts(b.h.db)).toEqual([]);
    expect(b.runs).toEqual([]);
    await b.source.module.connect({});
    expect(slackAccounts(b.h.db)).toEqual([]);
    expect(b.runs).toEqual([]);
    expect(b.h.events.map((e) => e.state)).toEqual(['opened', 'cancelled']);
  });

  it('Sign in again as another user is refused and keeps the workspace unchanged', async () => {
    const results: BrowserSignInResult[] = [
      signedIn(),
      { kind: 'wrong-account', identity: signedIn('T0001', 'U0002').identity },
    ];
    const b = browserHarness(() => results.shift()!);
    await b.source.module.connect({});
    const [account] = slackAccounts(b.h.db);
    const before = getSourceConnection(b.h.db, account!.id);
    const eventsBefore = b.h.events.length;
    await b.source.module.connect({ accountKey: ACME });
    expect(b.requests.at(-1)).toEqual({
      provider: 'slack',
      mode: 'reconnect',
      expected: { provider: 'slack', accountKey: ACME },
      signal: expect.any(AbortSignal),
    });
    // The connect block states the outcome `wrong-account` from the sign-in progress (D2): no failed event says it.
    expect(b.h.events.slice(eventsBefore).map((e) => e.state)).toEqual(['opened', 'cancelled']);
    expect(getSourceConnection(b.h.db, account!.id)).toEqual(before);
    expect(slackAccounts(b.h.db)).toHaveLength(1);
  });

  // Value: protects=a sign-in result is said once, by the connect block; fails_when=Connect sends a failed event with
  // its own sentence, or writes a connector error, for a sign-in result; why_new=clarify-source-connection-settings
  // task 2.6
  it('a refused sign-in sends no failed event and writes no error text (D2)', async () => {
    const other = signedIn('T0002', 'U0009', 'Other').identity;
    const results: BrowserSignInResult[] = [
      { kind: 'busy' },
      { kind: 'unavailable', reason: 'not-installed' },
      { kind: 'limit', connectedLabel: 'Acme' },
      { kind: 'several-signed-in', identities: [signedIn().identity, other] },
      { kind: 'already-connected', identity: other },
    ];
    const b = browserHarness(() => results.shift() ?? { kind: 'closed' });
    for (let i = 0; i < 5; i++) expect((await b.source.module.connect({})).error).toBeUndefined();
    expect(b.h.events.filter((e) => e.state === 'failed')).toEqual([]);
    expect(slackAccounts(b.h.db)).toEqual([]);
    expect(browserSignInOutcome({ kind: 'closed' })).toBe('nobody-signed-in');
  });

  // Value: protects=a workspace session from before the window connects on the user's click in the signed-in chooser,
  // with no window, as a new account with the catalog read first; fails_when=chooseSignedIn opens a window, binds
  // nothing or binds as a Reconnect; why_new=real app re-run 2026-12-07 (Slack could not connect a kept session after
  // review finding 10); seam=none
  it('a chosen signed-in workspace binds with no window and reads its catalog first', async () => {
    const b = browserHarness(() => signedIn());
    await b.source.module.connect({ accountKey: ACME, chooseSignedIn: true });
    expect(b.requests).toEqual([
      {
        provider: 'slack',
        mode: 'choose',
        expected: { provider: 'slack', accountKey: ACME },
        signal: expect.any(AbortSignal),
      },
    ]);
    const [account] = slackAccounts(b.h.db);
    expect(account?.account_key).toBe(ACME);
    expect(b.runs.map((s) => (s.kind === 'slack' ? s.step : null))).toEqual(['catalog']);
    expect(b.h.events.at(-1)).toMatchObject({ state: 'done' });
  });
});
