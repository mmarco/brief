import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LATEST_SCHEMA_VERSION, type Db } from '../../db/index';
import { openAt } from '../../db/testing/openAt';
import { browserAccountState, setBrowserAccountState } from '../../db/browser/browserAccounts';
import { ensureSourceAccount, setSourceEnabled } from '../../db/source/sourceAccounts';
import { slackAccountKey } from '../../db/slack/slackAccounts';
import type { SourceKind } from '../../source/kinds';
import type { BrowserAccountKey, BrowserAccountState, BrowserSignInProgress } from '../../shared/web/browserSession';
import { PROVIDER_ORIGINS } from '../../shared/node/browser-session/providerOrigins';
import { BrowserPageLeases } from './leases';
import { FakeBrowsers, FakeClock, FakeRuntime } from './testing/fakes';
import { BrowserVisibility } from './visibility';
import { createSignInProgress } from './signInProgress';
import {
  browserAccountOfRun,
  createBrowserRepair,
  recordBrowserFailure,
  repairCandidates,
  type BrowserRepairOwnerDeps,
} from './repairIpc';

const ada: BrowserAccountKey = { provider: 'google', accountKey: 'ada@example.com' };
const carol: BrowserAccountKey = { provider: 'google', accountKey: 'carol@example.com' };
const team: BrowserAccountKey = { provider: 'slack', accountKey: slackAccountKey('T0001', 'U0001') };
const outlook: BrowserAccountKey = { provider: 'microsoft', accountKey: 'tenant:dan@example.com' };
const number: BrowserAccountKey = { provider: 'whatsapp', accountKey: 'whatsapp:+15550001' };
const gone: BrowserAccountKey = { provider: 'google', accountKey: 'gone@example.com' };

const SOURCE: Record<BrowserAccountKey['provider'], SourceKind> = {
  google: 'gmail',
  microsoft: 'outlook-mail',
  slack: 'slack',
  whatsapp: 'whatsapp',
  apple: 'apple-mail',
};

let db: Db;
beforeEach(() => {
  db = openAt(':memory:', LATEST_SCHEMA_VERSION);
});
afterEach(() => db.close());

/** An account connected in Settings: an enabled source account and its browser state. */
function hold(account: BrowserAccountKey, state: BrowserAccountState, enabled = true): void {
  const source = ensureSourceAccount(db, SOURCE[account.provider], account.accountKey);
  if (enabled) setSourceEnabled(db, source.id, true);
  setBrowserAccountState(db, account, state, 5);
}

/** A session whose visible window counts its uses and runs on fakes. */
function fakeSession() {
  const runtime = new FakeRuntime();
  const browsers = new FakeBrowsers();
  const leases = new BrowserPageLeases({
    runtime,
    clock: new FakeClock(),
    idleStopMs: 60_000,
    isUsable: () => true,
    attach: browsers.attach,
  });
  const visibility = new BrowserVisibility({ runtime, leases, attach: browsers.attach });
  // `open` calls `openSession`, so this counts every visible session.
  const open = vi.spyOn(visibility, 'openSession');
  return {
    runtime,
    browsers,
    visibility,
    open,
    session: {
      visibility,
      origins: (p: BrowserAccountKey['provider']) => PROVIDER_ORIGINS[p],
      removeSiteData: vi.fn(),
    },
  };
}

function owner(session: ReturnType<typeof fakeSession>, extra: Partial<BrowserRepairOwnerDeps> = {}) {
  const sent: Array<[string, unknown]> = [];
  const deps: BrowserRepairOwnerDeps = {
    db: () => db,
    now: () => 9,
    session: async () => session.session,
    send: (event, payload) => void sent.push([event, payload]),
    ...extra,
  };
  return { repair: createBrowserRepair(deps), sent };
}

describe('repairCandidates', () => {
  it('offers every connected account that needs sign-in, in Settings order, with the count', () => {
    // Spec: scenario "Repair is offered with a count".
    hold(team, 'sign-in-again');
    hold(carol, 'sign-in-needed');
    hold(ada, 'sign-in-needed');
    hold(outlook, 'needs-update');
    hold(number, 'connected');
    // Disconnected: no enabled source account of its provider holds the key.
    hold(gone, 'sign-in-needed', false);
    const candidates = repairCandidates(db);
    expect(candidates).toEqual([
      { account: ada, label: 'ada@example.com', state: 'sign-in-needed' },
      { account: carol, label: 'carol@example.com', state: 'sign-in-needed' },
      { account: team, label: team.accountKey, state: 'sign-in-again' },
    ]);
    const { repair } = owner(fakeSession());
    expect(repair.candidates()).toEqual({ count: 3, candidates });
  });
});

describe('createBrowserRepair', () => {
  it('moves a connected account to sign-in-needed on a lost session and opens nothing', () => {
    // Spec: scenario "Nothing opens unasked".
    hold(ada, 'connected');
    const session = fakeSession();
    const { repair, sent } = owner(session);
    expect(recordBrowserFailure(db, carol, 'sign-in-needed', 9)).toBe(false);
    repair.runFailed(ada, 'sign-in-needed');
    expect(browserAccountState(db, ada)).toBe('sign-in-needed');
    expect(sent).toEqual([['onBrowserRepairCandidatesChanged', undefined]]);
    expect(repair.candidates().count).toBe(1);
    // Another failure kind, or an account that is not connected, changes nothing and sends nothing.
    repair.runFailed(ada, 'sign-in-needed');
    repair.runFailed(team, 'sign-in-needed');
    expect(sent).toHaveLength(1);
    expect(session.open).not.toHaveBeenCalled();
  });

  it('returns busy while another visible session is open', async () => {
    hold(ada, 'sign-in-needed');
    const session = fakeSession();
    const { repair } = owner(session);
    const open = session.visibility.open({ urls: ['about:blank'], after: async () => undefined });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await repair.start()).toEqual({ kind: 'busy' });
    session.runtime.quit();
    await open;
    expect(browserAccountState(db, ada)).toBe('sign-in-needed');
  });

  it('starts a repair only on request, sends its progress, and gives the renderer no endpoint, cookie or token', async () => {
    hold(ada, 'sign-in-needed');
    const session = fakeSession();
    const { repair, sent } = owner(session);
    expect(session.open).not.toHaveBeenCalled();
    const shown = repair.start();
    await vi.waitFor(() => expect(session.runtime.mode()).toBe('visible'));
    expect(session.runtime.visibleUrls).toHaveLength(1);
    // The user closes the window.
    session.runtime.quit();
    const result = await shown;
    expect(result).toEqual({ kind: 'closed', progress: [{ account: ada, state: 'still-needed' }] });
    expect(sent).toContainEqual(['onBrowserRepairProgress', [{ account: ada, state: 'still-needed' }]]);
    expect(sent[sent.length - 1]).toEqual(['onBrowserRepairCandidatesChanged', undefined]);
    const json = JSON.stringify({ candidates: repair.candidates(), sent, result }).toLowerCase();
    for (const word of ['endpoint', 'cookie', 'token', 'ws://', 'devtools']) expect(json).not.toContain(word);
  });
});

// Value: protects=the connect block of each provider shows the phase of a repair session and 1 result for each of its
// accounts (clarify-source-connection-settings D1); fails_when=a provider of the session gets no phase or no result;
// why_new=task 2.5; seam=the visible session runs on fakes
describe('repair sign-in progress', () => {
  it.each(['opening', 'open'] as const)('cancels during %s without binding an account', async (phase) => {
    hold(ada, 'sign-in-needed');
    const session = fakeSession();
    const progress = createSignInProgress({ send: () => undefined });
    const { repair } = owner(session, { signInProgress: progress });
    const result = repair.start();
    try {
      await vi.waitFor(() => expect(progress.current()[0]?.phase).toBe(phase), { interval: 5 });
      const attemptId = progress.current()[0]?.attemptId;
      expect(attemptId).toEqual(expect.any(Number));
      expect(progress.cancel(attemptId!)).toBe(true);
      expect(await result).toEqual({ kind: 'closed', progress: [{ account: ada, state: 'still-needed' }] });
      expect(browserAccountState(db, ada)).toBe('sign-in-needed');
      expect(progress.cancel(attemptId!)).toBe(false);
    } finally {
      await vi.waitFor(
        () => {
          if (session.runtime.mode() === 'visible') session.runtime.quit();
          expect(progress.current()[0]?.phase).toBe('done');
        },
        { interval: 5 },
      );
    }
  });

  it('reports the phase of the session to each provider, and 1 result for each account at done', async () => {
    hold(ada, 'sign-in-needed');
    hold(team, 'sign-in-needed');
    const session = fakeSession();
    const reported: BrowserSignInProgress[] = [];
    const owners = new Set<symbol>();
    const { repair } = owner(session, {
      signInProgress: {
        owner: () => Symbol('repair'),
        report: (progress, by) => {
          owners.add(by);
          reported.push(progress);
        },
      },
    });
    const shown = repair.start();
    await vi.waitFor(() => expect(session.runtime.mode()).toBe('visible'));
    session.runtime.quit();
    await shown;
    expect(reported.map((each) => `${each.provider}:${each.phase}`)).toEqual([
      'google:opening',
      'slack:opening',
      'google:open',
      'slack:open',
      'google:checking',
      'slack:checking',
      'google:done',
      'slack:done',
    ]);
    expect(reported.slice(-2)).toEqual([
      {
        provider: 'google',
        source: 'gmail',
        mode: 'repair',
        accountKey: null,
        phase: 'done',
        results: [{ accountKey: ada.accountKey, label: 'ada@example.com', outcome: 'nobody-signed-in' }],
      },
      {
        provider: 'slack',
        source: 'slack',
        mode: 'repair',
        accountKey: null,
        phase: 'done',
        results: [{ accountKey: team.accountKey, label: expect.any(String), outcome: 'nobody-signed-in' }],
      },
    ]);
    // The session reports as 1 owner, so a running sign-in of another owner keeps its phase (review F6).
    expect(owners.size).toBe(1);
  });
});

describe('browserAccountOfRun', () => {
  it('names the browser account of a failed run of every moved source, and of no other source', () => {
    const gmail = ensureSourceAccount(db, 'gmail', 'ada@example.com');
    const slack = ensureSourceAccount(db, 'slack', team.accountKey);
    const whatsapp = ensureSourceAccount(db, 'whatsapp', 'whatsapp:+15550001');
    expect(browserAccountOfRun(db, 'gmail', gmail.id)).toEqual(ada);
    expect(browserAccountOfRun(db, 'slack', slack.id)).toEqual(team);
    expect(browserAccountOfRun(db, 'whatsapp', whatsapp.id)).toEqual({
      provider: 'whatsapp',
      accountKey: 'whatsapp:+15550001',
    });
    const messages = ensureSourceAccount(db, 'imessage', 'store');
    expect(browserAccountOfRun(db, 'imessage', messages.id)).toBeNull();
  });
});
