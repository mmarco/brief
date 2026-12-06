/**
 * Slack's IPC (add-slack-source, D116): through the real registry, with Slack
 * in main wired over the in-process fixture. No token, cookie or URL carrying
 * either crosses to the window: not in a sign-in event, the picker, a reply or
 * a status row; a pasted link is loaded only when it is a Slack link, and is
 * never echoed back.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { rmSync } from 'node:fs';
import { join } from 'node:path';

const userData = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { join } = require('node:path') as typeof import('node:path');
  return mkdtempSync(join(tmpdir(), 'brief-slack-ipc-'));
});
vi.mock('electron', () => ({
  app: { getPath: () => userData, isPackaged: true, getLocaleCountryCode: () => 'US', getAppPath: () => '/app' },
}));

import { FIXTURE_CONVERSATIONS as C } from '../../connectors/slack/fixture-core.mjs';
import { getSourceConnection } from '../../db/source/sourceAccounts';
import type { SlackPicker } from '../../shared/web/slack';
import { SECRET_PARTS, SECRET_SESSION, slackHarness, type SlackHarness } from '../sources/slack/testing/moduleHarness';
import { IpcArgumentError } from './registry';
import { createSlackIpc } from './slack';
import { registered } from './testing/registered';

const NOW = Math.floor(Date.now() / 86_400_000) * 86_400_000;
const harnesses: SlackHarness[] = [];
afterEach(() => {
  for (const h of harnesses.splice(0)) h.dispose();
  for (const dir of ['connector-state', 'source-files']) rmSync(join(userData, dir), { recursive: true, force: true });
});
afterAll(() => {
  rmSync(userData, { recursive: true, force: true });
});

function setup() {
  const h = slackHarness({ userData, now: NOW });
  harnesses.push(h);
  /** What the `.env` session reader returns (devSession.ts: null outside a dev build). */
  const dev: { session: { token: string; cookie: string } | null } = { session: null };
  const invoke = registered(
    createSlackIpc({
      signInLink: h.source.signInLink,
      picker: h.source.picker,
      refreshPicker: h.source.refreshPicker,
      setSelection: h.source.setSelection,
      setWindow: h.source.setWindow,
      freeFiles: h.source.freeFiles,
      connect: (o) => h.source.module.connect(o),
      devSession: () => dev.session,
    }),
  );
  return { h, invoke, dev };
}
/** Every console line written during `fn`. */
async function consoleDuring(fn: () => Promise<void>): Promise<string> {
  const lines: unknown[][] = [];
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      lines.push(args);
    }),
  );
  try {
    await fn();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  return JSON.stringify(lines.map((l) => l.map((v) => (v instanceof Error ? `${v.name}: ${v.message}` : String(v)))));
}

/** Everything that crossed, as text: no part of the session may be in it. */
function expectNoSession(crossed: unknown): void {
  const text = JSON.stringify(crossed);
  for (const part of [...SECRET_PARTS, SECRET_SESSION.token, SECRET_SESSION.cookie, 'xoxc-', 'xoxd-'])
    expect(text).not.toContain(part);
}

describe('Slack IPC', () => {
  it('a pasted link reaches the open sign-in window only when it is a Slack link, and only while one is open', async () => {
    const { h, invoke } = setup();
    expect(invoke('slackSignInLink', 'https://app.slack.com/t/acme/login/z-app-1')).toEqual({ ok: false });
    h.behaviour.next = 'wait';
    const signing = h.source.module.connect({});
    for (let i = 0; i < 50 && !h.windows.length; i++) await new Promise((r) => setTimeout(r, 2));
    const refused = [
      'https://slack.com.evil.io/login',
      ['https://', 'slack.com', '@', 'evil.io/'].join(''),
      'http://acme.slack.com/',
      'https://acme.slack.com:8443/',
      'javascript:alert(1)',
      'https://evil.io/?next=https://app.slack.com/',
    ];
    for (const url of refused) expect(invoke('slackSignInLink', url), url).toEqual({ ok: false });
    expect(invoke('slackSignInLink', ' https://app.slack.com/t/acme/login/z-app-1 ')).toEqual({ ok: true });
    expect(h.windows[0]!.pasted).toEqual(['https://app.slack.com/t/acme/login/z-app-1']);
    expect(() => invoke('slackSignInLink', '')).toThrow(IpcArgumentError);
    expect(() => invoke('slackSignInLink', 'x'.repeat(4001))).toThrow(IpcArgumentError);
    h.windows[0]!.signIn();
    await signing;
    // The window is gone: a later link loads nothing.
    expect(invoke('slackSignInLink', 'https://app.slack.com/')).toEqual({ ok: false });
  });

  it('no token, cookie or tokened URL crosses: sign-in events, the picker, replies and status rows', async () => {
    const { h, invoke } = setup();
    await h.source.module.connect({});
    const accountId = h.events.find((e) => e.state === 'done')!.accountId!;
    const picker = invoke<SlackPicker>('getSlackPicker', accountId);
    expect(picker.rows.length).toBeGreaterThan(0);
    const replies = [
      picker,
      invoke('setSlackSelection', accountId, [
        { conversationId: C.dm, selected: true },
        { conversationId: C.design, selected: true },
      ]),
      invoke('setSlackWindow', accountId, 180),
    ];
    await h.idle();
    replies.push(
      await invoke<Promise<unknown>>('freeSlackFiles', accountId),
      invoke('getSlackPicker', accountId),
      invoke('refreshSlackPicker', accountId, 'catalog'),
      invoke('refreshSlackPicker', accountId, 'suggestions'),
    );
    await h.idle();
    // A failed Sign in again and a lost session put error states on the events and the row.
    h.env.SLACRAWL_STUB_SCENARIO = 'wrong-user';
    await h.source.module.connect({ accountKey: h.rows()[0]![0] });
    h.env.SLACRAWL_STUB_SCENARIO = 'invalid-auth';
    await h.source.module.runScheduled!(accountId, getSourceConnection(h.db, accountId).generation, 'k');
    const rows = h.source.module.statusExtras?.();
    expect(rows?.accounts?.[0]?.state).toBe('reconnect-needed');
    expect(
      h.events.map((e) => e.state).filter((st, i, all) => st !== 'reading-catalog' || all[i - 1] !== 'reading-catalog'),
    ).toEqual(['opened', 'verifying', 'reading-catalog', 'done', 'opened', 'verifying', 'failed']);
    // Events carry states, codes, the workspace and user names, an account id and catalog counts: nothing else.
    for (const e of h.events)
      expect(
        Object.keys(e).every((k) =>
          ['signInId', 'state', 'error', 'workspace', 'user', 'accountId', 'expected', 'catalog'].includes(k),
        ),
        JSON.stringify(e),
      ).toBe(true);
    expectNoSession({ events: h.events, replies, rows });
  });

  it('a pasted session signs in once and never comes back: not in a reply, an event, a row, the picker or the console', async () => {
    const { h, invoke } = setup();
    let reply: unknown;
    const logged = await consoleDuring(async () => {
      // As copied from a browser's Cookie header: `d=` in front, other cookies after.
      reply = await invoke('slackSignInWithSession', {
        signInId: 'paste-attempt-1',
        token: SECRET_SESSION.token,
        cookie: `d=${SECRET_SESSION.cookie}; d-s=1700000000; lc=1`,
      });
    });
    expect(h.openWindow).not.toHaveBeenCalled();
    expect(
      h.events
        .map((e) => [e.signInId, e.state])
        .filter(([, st], i, all) => st !== 'reading-catalog' || all[i - 1]?.[1] !== 'reading-catalog'),
    ).toEqual([
      ['paste-attempt-1', 'verifying'],
      ['paste-attempt-1', 'reading-catalog'],
      ['paste-attempt-1', 'done'],
    ]);
    const accountId = h.events.at(-1)!.accountId!;
    // The helper got exactly the normalized cookie, through its environment.
    expect(h.helperCalls[0]?.env).toMatchObject({
      SLACK_TOKEN: SECRET_SESSION.token,
      SLACK_COOKIE: SECRET_SESSION.cookie,
    });
    expectNoSession({
      reply,
      events: h.events,
      rows: h.source.module.statusExtras?.(),
      picker: invoke('getSlackPicker', accountId),
      logged,
    });
    // Sign in again with a pasted session of another user is refused like the window's.
    h.env.SLACRAWL_STUB_SCENARIO = 'wrong-user';
    const refusedLog = await consoleDuring(async () => {
      reply = await invoke('slackSignInWithSession', {
        signInId: 'paste-attempt-2',
        token: SECRET_SESSION.token,
        cookie: SECRET_SESSION.cookie,
        accountKey: h.rows()[0]![0],
      });
    });
    expect(h.events.at(-1)).toMatchObject({ signInId: 'paste-attempt-2', state: 'failed', error: 'wrong-account' });
    expectNoSession({ reply, events: h.events, logged: refusedLog });
  });

  // Value: protects=catalog progress crossing to the renderer carries counts, phase and a date only (show-import-progress D7); fails_when=a name, title, id or token rides the catalog field; why_new=new field; seam=none
  it('catalog events carry counts, phase and a date only', () => {
    const allowed = new Set([
      'phase',
      'channels',
      'directMessages',
      'unread',
      'suggestReachedAt',
      'suggested',
      'suggestFailed',
    ]);
    const event: import('../../shared/web/slack').SlackSignInEvent = {
      signInId: 's',
      state: 'reading-catalog',
      catalog: { phase: 'suggest', channels: 3, directMessages: 2, unread: 1, suggestReachedAt: 1, suggested: 4 },
    };
    for (const [k, v] of Object.entries(event.catalog!)) {
      expect(allowed.has(k)).toBe(true);
      if (k !== 'phase' && k !== 'suggestFailed') expect(typeof v).toBe('number');
    }
  });

  it('refuses a malformed pasted session without echoing it', async () => {
    const { h, invoke } = setup();
    for (const args of [
      { signInId: 'paste-attempt-3', token: 'xoxb-EXAMPLE-SECRETTOKEN-bot', cookie: SECRET_SESSION.cookie },
      { signInId: 'paste-attempt-3', token: SECRET_SESSION.token, cookie: 'x'.repeat(8001) },
      { signInId: 'paste-attempt-3', token: SECRET_SESSION.token, cookie: SECRET_SESSION.cookie, extra: 'SECRETTOKEN' },
      { signInId: 'bad', token: SECRET_SESSION.token, cookie: SECRET_SESSION.cookie },
    ]) {
      let thrown: unknown;
      try {
        invoke('slackSignInWithSession', args);
      } catch (e) {
        thrown = e;
      }
      expect(thrown).toBeInstanceOf(IpcArgumentError);
      expectNoSession({ message: (thrown as Error).message });
    }
    // Well-formed for the contract, but no cookie once normalized: refused in main, nothing verified.
    const logged = await consoleDuring(async () => {
      await invoke('slackSignInWithSession', {
        signInId: 'paste-attempt-4',
        token: SECRET_SESSION.token,
        cookie: 'd=; d-s=SECRETCOOKIE',
      });
    });
    expect(h.events).toEqual([{ signInId: 'paste-attempt-4', state: 'failed', error: 'session-invalid' }]);
    expect(h.helperCalls).toEqual([]);
    expectNoSession({ events: h.events, logged });
  });

  it('the dev .env session: only a boolean crosses, and without one the sign-in is refused', async () => {
    const { h, invoke, dev } = setup();
    expect(invoke('getSlackDevSession')).toEqual({ available: false });
    expect(() => invoke('slackSignInWithDevSession', { signInId: 'dev-attempt-1' })).toThrow(
      'slack-dev-session-unavailable',
    );
    expect(h.events).toEqual([]);
    dev.session = { ...SECRET_SESSION };
    expect(invoke('getSlackDevSession')).toEqual({ available: true });
    const reply = await invoke('slackSignInWithDevSession', { signInId: 'dev-attempt-2' });
    expect(h.events.at(-1)).toMatchObject({ signInId: 'dev-attempt-2', state: 'done' });
    expectNoSession({ reply, events: h.events, rows: h.source.module.statusExtras?.() });
    expect(() => invoke('getSlackDevSession', 'x')).toThrow(IpcArgumentError);
  });

  it('the browser sign-in: connects through the sheet, nothing tokened crosses, strict arguments', async () => {
    const { h, invoke } = setup();
    const reply = await invoke('slackSignInWithBrowser', { signInId: 'browser-attempt-1' });
    expect(h.webAuth.started).toHaveLength(1);
    expect(h.events.at(-1)).toMatchObject({ signInId: 'browser-attempt-1', state: 'done' });
    expectNoSession({ reply, events: h.events, rows: h.source.module.statusExtras?.() });
    expect(() =>
      invoke('slackSignInWithBrowser', { signInId: 'browser-attempt-2', url: 'slack://T1/magic-login/k' }),
    ).toThrow(IpcArgumentError);
    expect(() => invoke('slackSignInWithBrowser', { signInId: 'not an id' })).toThrow(IpcArgumentError);
    expect(h.webAuth.started).toHaveLength(1);
  });

  it('refuses malformed picker selections and windows before main sees them', () => {
    const { invoke } = setup();
    expect(() => invoke('setSlackSelection', 'a', [{ conversationId: 'C1;DROP', selected: true }])).toThrow(
      IpcArgumentError,
    );
    expect(() => invoke('setSlackSelection', 'a', [{ conversationId: 'C123', selected: true, token: 'x' }])).toThrow(
      IpcArgumentError,
    );
    expect(() => invoke('setSlackWindow', 'a', 17)).toThrow(IpcArgumentError);
    expect(() => invoke('getSlackPicker')).toThrow(IpcArgumentError);
    expect(() => invoke('refreshSlackPicker', 'a', 'everything')).toThrow(IpcArgumentError);
  });
});
