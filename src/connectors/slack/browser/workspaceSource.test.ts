import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachBrowser, type AttachedBrowser, type Page } from '../../../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../../shared/node/browser-session/errors';
import type { Pacer } from '../../../shared/node/browser-session/pacing';
import { startTestChromium, type TestChromium } from '../../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../../../shared/node/browser-session/testing/fixturePageServer';
import { validateSlackPayload } from '../../../source/payloads/slack';
import { mapSlackProfile } from '../source-mapper';
import { SlackError } from '../errors';
import {
  assertSlackReadCall,
  createSlackBrowserWorkspaceSource,
  isSlackReadCall,
  SLACK_WEB_METHODS,
} from './workspaceSource';
import {
  createSlackWebFixture,
  fixtureSha256,
  fixtureTs,
  SLACK_FIXTURE_NOTES,
  type SlackFixtureTeam,
  type SlackWebFixture,
} from './__fixtures__/slackWeb';

let server: FixturePageServer;
let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let workDir: string;
let fixture: SlackWebFixture;
let teams: SlackFixtureTeam[];
let page: Page;

/** A path whose requests the server never answers: they end only when the page gives them up. */
let stuck: string | null = null;

// Node fetch does not use Chromium's resolver for fixture subdomains of localhost.
const emojiOrigin = (): string => `http://127.0.0.1:${server.address().port}`;

beforeAll(async () => {
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-static-pages'), {
    route: (request) =>
      stuck && request.path.startsWith(stuck)
        ? new Promise<undefined>((resolve) => request.closed?.addEventListener('abort', () => resolve(undefined)))
        : fixture.route(
            request.headers.host === new URL(emojiOrigin()).host
              ? { ...request, provider: 'slack', app: 'emoji' }
              : request,
          ),
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-slack-browser-'));
  workDir = mkdtempSync(join(tmpdir(), 'brief-slack-work-'));
  chromium = await startTestChromium({ profileDir });
  browser = await attachBrowser(chromium.endpoint);
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await chromium?.stop();
  await server?.close();
  rmSync(profileDir, { recursive: true, force: true });
  rmSync(workDir, { recursive: true, force: true });
});

beforeEach(async () => {
  stuck = null;
  teams = [{ team: 'T0001', user: 'U0001', name: 'Acme' }];
  fixture = createSlackWebFixture({ teams: () => teams, emojiOrigin });
  page = (await browser.newPage()).page;
  return async () => {
    await page.close().catch(() => undefined);
  };
});

/** A pacer that never waits and records each throttle's wait. */
function recordingPacer(): Pacer & { throttles: Array<number | undefined> } {
  const throttles: Array<number | undefined> = [];
  return {
    throttles,
    beforeRequest: async () => undefined,
    throttled: (ms) => void throttles.push(ms),
    succeeded: () => undefined,
  };
}

function source(
  o: {
    pacer?: Pacer;
    team?: string;
    user?: string;
    pageLimit?: number;
    maxHistoryPages?: number;
    signal?: AbortSignal;
    callTimeoutMs?: number;
  } = {},
) {
  const origins = server.origins('slack');
  return createSlackBrowserWorkspaceSource(page, {
    ...(o.pageLimit ? { pageLimit: o.pageLimit } : {}),
    ...(o.maxHistoryPages ? { maxHistoryPages: o.maxHistoryPages } : {}),
    ...(o.callTimeoutMs ? { callTimeoutMs: o.callTimeoutMs } : {}),
    origins: { ...origins, app: { ...origins.app, emoji: emojiOrigin() } },
    pacer: o.pacer ?? recordingPacer(),
    signal: o.signal ?? new AbortController().signal,
    team: o.team ?? 'T0001',
    user: o.user ?? 'U0001',
    emojiIntervalMs: 0,
    // The class pace waits are recorded, not waited: these tests check what is read.
    sleep: async (ms) => void waits.push(ms),
  });
}

const PACE = { history: 40, files: 20, search: 10, meta: 30 };
const waits: number[] = [];

describe('Slack browser workspace source: catalog, users, emoji and files (D5, D14)', () => {
  it('reads the catalog, sections, counts and the user’s own profile; the profile passes the mapper', async () => {
    const s = source();
    await s.readCatalog(PACE);
    await s.readCounts(PACE);
    const view = s.view();
    expect(view.self()).toMatchObject({ team_id: 'T0001', team_name: 'Acme', user_id: 'U0001' });
    const catalog = view.catalog();
    expect(catalog.map((c) => [c.conversation_id, c.kind, c.is_member])).toEqual([
      ['C1001', 'channel', 1],
      ['C1002', 'channel', 0],
      ['D1001', 'im', 1],
      ['D1002', 'im', 1],
    ]);
    expect(catalog[0]).toMatchObject({ name: 'general', starred: 1, section_name: 'Projects', has_unreads: 1 });
    expect(catalog[2]).toMatchObject({ user_id: 'U0002', member_ids: ['U0002'], name: '' });
    // The real catalog (2026-12-06): the DM with Slackbot has no name and the user USLACKBOT.
    expect(catalog[3]).toMatchObject({ user_id: 'USLACKBOT', name: 'Slackbot' });
    expect(view.vipUsers()).toEqual(['U0002']);
    const me = view.user('U0001');
    expect(me).toMatchObject({ display_name: 'Fixture', email: 'fixture.user@acme.example' });
    const payload = mapSlackProfile(me!, { teamId: 'T0001', selfId: 'U0001', region: 'US' });
    expect(() => validateSlackPayload(payload as unknown as Parameters<typeof validateSlackPayload>[0])).not.toThrow();
    expect(payload).toMatchObject({ self: true, email: 'fixture.user@acme.example' });
    // No workspace-wide listing: the catalog read names no channel or member list.
    const methods = fixture.methodsOf('T0001');
    expect(methods).toEqual([
      'client.userBoot',
      'auth.test',
      'client.userBoot',
      'users.channelSections.list',
      'users.info',
      'client.counts',
    ]);
  });

  it('downloads a named file with the page’s cookies', async () => {
    const s = source();
    const out = join(workDir, 'notes.txt');
    const got = await s.downloadFile('F1001', out, PACE);
    expect(readFileSync(out)).toEqual(SLACK_FIXTURE_NOTES);
    expect(got).toEqual({ size: SLACK_FIXTURE_NOTES.length, sha256: fixtureSha256(SLACK_FIXTURE_NOTES) });
    expect(fixture.calls()).toContain('GET /files-pri/T0001-F1001');
  });

  it('pins the reviewed methods and refuses any other method before a request', async () => {
    expect([...SLACK_WEB_METHODS]).toEqual([
      'auth.test',
      'client.userBoot',
      'users.channelSections.list',
      'client.counts',
      'search.messages',
      'conversations.history',
      'conversations.replies',
      'subscriptions.thread.getView',
      'users.info',
      'emoji.list',
      'files.info',
    ]);
    for (const method of SLACK_WEB_METHODS) expect(isSlackReadCall('POST', `/api/${method}`)).toBe(true);
    for (const method of [
      'conversations.list',
      'users.list',
      'conversations.mark',
      'chat.delete',
      'chat.update',
      'chat.postMessage',
      'reactions.add',
      'conversations.join',
      'files.upload',
      'users.setPresence',
    ])
      expect(() => assertSlackReadCall('POST', `/api/${method}`)).toThrow(SlackError);
    expect(() => assertSlackReadCall('GET', '/api/users.list')).toThrow(SlackError);
    expect(() => assertSlackReadCall('POST', '/api/users.info?user=U1')).toThrow(SlackError);
    expect(isSlackReadCall('GET', '/client/T0001')).toBe(true);
    expect(isSlackReadCall('GET', '/files-pri/T0001-F1001/download/notes.txt')).toBe(true);
    expect(isSlackReadCall('GET', '/files-pri/T0001-F1001/notes.txt')).toBe(false);
    const before = fixture.calls().length;
    expect(before).toBe(0);
  });

  it('keeps the token and the cookie in the page: no returned value, error or log holds them', async () => {
    const logged: unknown[] = [];
    const spies = (['log', 'warn', 'error', 'info', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args)),
    );
    const seen: string[] = [];
    try {
      const s = source();
      await s.readCatalog(PACE);
      await s.readCounts(PACE);
      await s.readSuggestions(PACE);
      await s.readEmojiList(PACE);
      const out = join(workDir, 'leak.txt');
      seen.push(JSON.stringify(await s.downloadFile('F1001', out, PACE)));
      const view = s.view();
      seen.push(
        JSON.stringify([view.self(), view.catalog(), view.countsOnly(), view.emoji(), view.user('U0001')]),
        JSON.stringify([...s.held.fileUrls]),
      );
      // A lost session and a changed answer: their errors hold no secret either.
      fixture.setMalformed('client.counts');
      await s.readCounts(PACE).catch((e: unknown) => seen.push(String(e), JSON.stringify(e)));
      fixture.setMalformed(null);
      teams = [];
      await source()
        .readCatalog(PACE)
        .catch((e: unknown) => seen.push(String(e), JSON.stringify(e)));
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    const text = [...seen, JSON.stringify(logged)].join('\n');
    expect(text).not.toContain(fixture.token('T0001'));
    expect(text).not.toContain(fixture.cookie());
    expect(text).not.toContain('xoxc-');
  });

  it('a sibling user is inconclusive and a signed-out workspace needs a sign-in', async () => {
    await expect(source({ user: 'U0002' }).readCatalog(PACE)).rejects.toMatchObject({ code: 'slack-offline' });
    teams = [];
    await expect(source().readCatalog(PACE)).rejects.toBeInstanceOf(BrowserSignInNeededError);
  });

  it('a changed answer needs an update and keeps what the workspace held', async () => {
    const s = source();
    await s.readCounts(PACE);
    const held = s.view().catalog().length + s.view().countsOnly().length;
    fixture.setMalformed('client.counts');
    await expect(s.readCounts(PACE)).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
    expect(s.view().catalog().length + s.view().countsOnly().length).toBe(held);
  });

  it('waits twice Slack’s retry time after a rate limit; 2 in a row pause the workspace (D119)', async () => {
    const pacer = recordingPacer();
    const s = source({ pacer });
    waits.length = 0;
    await s.readCatalog(PACE);
    // One request of a class at a time, at most `meta` (30) a minute: 2 s between the 3 metadata reads.
    expect(waits).toHaveLength(2);
    for (const wait of waits) expect(wait > 1_000 && wait <= 2_000).toBe(true);
    fixture.throttle(1, 3);
    await s.readCounts(PACE);
    expect(pacer.throttles).toEqual([6000]);
    fixture.throttle(2, 3);
    const paused = await s.readCounts(PACE).catch((e: unknown) => e);
    expect(paused).toBeInstanceOf(SlackError);
    expect((paused as SlackError).code).toBe('slack-rate-paused');
  });

  it('lists custom emoji names, addresses and aliases, and downloads images with no session and no redirect', async () => {
    const s = source();
    await s.readEmojiList(PACE);
    expect(
      s
        .view()
        .emoji()
        .map((e) => [e.name, e.alias_for]),
    ).toEqual([
      ['blink', null],
      ['party', null],
      ['shipit', 'party'],
    ]);
    const out = mkdtempSync(join(workDir, 'emoji-'));
    const lines: Array<{ name: string; outcome: string; file?: string }> = [];
    const result = await s.fetchEmojiImages(['party', 'shipit', 'blink', 'away', 'none'], out, join(out, 'yield'), {
      onImage: (line) => void lines.push(line),
    });
    expect(result).toEqual({ yielded: false });
    expect(lines.map((l) => [l.name, l.outcome])).toEqual([
      ['party', 'ok'],
      ['shipit', 'ok'],
      ['blink', 'redirect-refused'],
      ['away', 'not-listed'],
      ['none', 'not-listed'],
    ]);
    expect(lines[0]!.file).toMatch(/^[0-9a-f]{64}$/);
    expect(fixture.emojiRequests().length).toBe(3);
    expect(fixture.emojiRequests().every((r) => !r.credentials)).toBe(true);
    // The emoji list is the one workspace-wide listing.
    expect(fixture.methodsOf('T0001')).toEqual(['client.userBoot', 'auth.test', 'emoji.list']);
  });
});

describe('Slack browser workspace source: page size and page limit of a walk', () => {
  const history = (): string[] => fixture.methodsOf('T0001').filter((m) => m === 'conversations.history');

  it('walks a conversation in pages of the given size, down to `since`', async () => {
    const s = source({ pageLimit: 1 });
    await s.walk([{ id: 'C1001', since: '0' }], PACE);
    // 3 top-level messages in pages of 1: the cursor of each page reads the next one.
    expect(history()).toHaveLength(3);
    expect(s.view().messagesAfter('C1001', '', null, 'U0001', 100)).toHaveLength(4);
  });

  it('stops a walk at the page limit, with the threads and senders of what it read', async () => {
    const s = source({ pageLimit: 1, maxHistoryPages: 2 });
    const progress: string[] = [];
    await s.walk([{ id: 'C1001', since: '0' }], PACE, { onProgress: (p) => void progress.push(p.phase) });
    expect(history()).toHaveLength(2);
    expect(progress).toEqual(['page', 'page', 'conversation']);
    const view = s.view();
    // The 2 newest top-level messages and the reply of the thread; not the oldest message.
    const read = view.messagesAfter('C1001', '', null, 'U0001', 100);
    expect(read).toHaveLength(3);
    expect(read.some((m) => m.thread_ts !== null && m.thread_ts !== m.ts)).toBe(true);
    expect(view.files('C1001', read[0]!.ts)).toEqual([]);
    expect(fixture.methodsOf('T0001')).toContain('users.info');
    // The walk's mark covers only what it read.
    expect(view.walkedOldest('C1001', '0', null)).toBe(read[0]!.ts);
  });
});

describe('Slack browser workspace source: the read before an import (prepareImport)', () => {
  const historyOf = (channel: string): number =>
    fixture.apiCalls().filter((c) => c.method === 'conversations.history' && c.channel === channel).length;

  // Value: protects=a conversation Slack refuses before an import-only run is reported, holds nothing and does not stop the other conversations, so the driver keeps its owed range; fails_when=prepareImport swallows the refusal and reports the import as done; why_new=second review pass 2026-12-07 (prepareImport swallows a refusal); seam=none
  it('reports a refused conversation and a gone one, holds nothing of them, and reads the others', async () => {
    // A private conversation that the user left: Slack answers `not_in_channel`.
    const w = fixture.workspace('T0001');
    w.conversations.push({ id: 'G1001', name: 'left', kind: 'private', member: false });
    w.messages.set('G1001', [{ ts: fixtureTs(Date.now(), 3_600_000), user: 'U0002', text: 'Owed page' }]);
    const s = source();
    const result = await s.prepareImport!(
      [
        { conversationId: 'G1001', since: '0' },
        { conversationId: 'C9999', since: '0' },
        { conversationId: 'D1001', since: '0' },
      ],
      PACE,
    );
    expect(result).toEqual({
      refused: [{ conversationId: 'G1001', code: 'not_in_channel' }],
      unavailable: ['C9999'],
      waiting: [],
      read: ['D1001'],
    });
    const view = s.view();
    expect(view.messagesAfter('G1001', '', null, 'U0001', 100)).toEqual([]);
    expect(view.messagesAfter('D1001', '', null, 'U0001', 100)).toHaveLength(2);
  });

  // Value: protects=a conversation waiting out Slack's refusal is not read again during its backoff (owner decision 2026-12-07), and one that the worker holds is not read at all; fails_when=prepareImport reads a waiting conversation, or reads a held one again; why_new=second review pass 2026-12-07; seam=none
  it('makes no Slack request for a waiting conversation it does not hold, and none for a held one', async () => {
    const s = source();
    await s.walk([{ id: 'C1001', since: '0' }], PACE);
    const reached = s.view().walkedOldest('C1001', '0', null)!;
    const before = historyOf('C1001');
    const result = await s.prepareImport!(
      [
        { conversationId: 'D1001', since: '0', waiting: true },
        { conversationId: 'C1001', since: reached, waiting: true },
      ],
      PACE,
    );
    expect(result).toEqual({ refused: [], unavailable: [], waiting: ['D1001'], read: [] });
    expect(historyOf('D1001')).toBe(0);
    expect(historyOf('C1001')).toBe(before);
  });
});

describe('Slack browser workspace source: reads that never answer', () => {
  const requests = (prefix: string): number => server.requests().filter((r) => r.path.startsWith(prefix)).length;

  // Value: protects=a history read that never completes ends as Slack offline, a retryable error of the run (not needs-update, not sign-in-needed), and a file read that never completes fails that 1 file (make-source-imports-resilient 16.2), so the account's page lease is released; fails_when=the read waits until the worker's progress deadline; why_new=second review pass 2026-12-07 (callInPage and fetchFile have no timeout); seam=fixture pages
  it('ends a history read that never answers as Slack offline, and a file read that never answers as 1 failed file', async () => {
    const s = source({ callTimeoutMs: 400 });
    await s.readCatalog(PACE);
    stuck = '/api/conversations.history';
    const before = requests(stuck);
    await expect(s.walk([{ id: 'C1001', since: '0' }], PACE)).rejects.toMatchObject({ code: 'slack-offline' });
    // A read that timed out is not sent again within the same call.
    expect(requests(stuck) - before).toBe(1);

    stuck = '/files-pri/';
    const files = requests(stuck);
    await expect(s.downloadFile('F1001', join(workDir, 'stuck.txt'), PACE)).rejects.toMatchObject({
      code: 'slack-file-read-failed',
    });
    expect(requests(stuck) - files).toBe(1);
  }, 30_000);

  // Value: protects=an abort of the run ends an in-flight Slack read promptly with the abort; fails_when=the read ignores the run's abort signal; why_new=second review pass 2026-12-07; seam=fixture pages
  it('ends an in-flight read promptly at an abort of the run', async () => {
    const controller = new AbortController();
    const s = source({ signal: controller.signal });
    await s.readCatalog(PACE);
    stuck = '/api/conversations.history';
    const before = requests(stuck);
    const outcome = s.walk([{ id: 'C1001', since: '0' }], PACE).catch((error: unknown) => error as Error);
    await expect.poll(() => requests('/api/conversations.history') - before, { timeout: 5_000 }).toBe(1);
    const aborted = Date.now();
    controller.abort();
    expect(((await outcome) as Error).name).toBe('AbortError');
    expect(Date.now() - aborted).toBeLessThan(1_000);
  }, 30_000);
});
