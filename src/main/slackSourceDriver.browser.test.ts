/**
 * The Slack driver with the browser workspace source (add-browser-session-sources D5, D14, task 8.5): fixture pages of
 * the Slack web client in a test Chromium, no helper and no store.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../db';
import { activateSlack, slackAccount } from '../db/slack/slackAccounts';
import {
  markSlackWalkProgress,
  setSlackSelection,
  SLACK_REFUSED_BACKOFF_MS,
  slackConversation,
} from '../db/slack/slackConversations';
import { readSourceRecords, putSourceRecord } from '../db/source/sourceRecords';
import { slackRepository } from '../db/slack/slack';
import { captureSourceVersion } from '../db/source/sourceVersions';
import { slackMessageKey } from '../source/payloads/slack';
import type { SourceEnvelope } from '../source/contract';
import { attachBrowser, type AttachedBrowser, type Page } from '../shared/node/browser-session/attach';
import { BrowserSignInNeededError } from '../shared/node/browser-session/errors';
import { startTestChromium, type TestChromium } from '../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../shared/node/browser-session/testing/fixturePageServer';
import { SlackHeldWorkspace } from '../connectors/slack/held-workspace';
import { createSlackBrowserWorkspaceSource } from '../connectors/slack/browser/workspaceSource';
import {
  createSlackWebFixture,
  fixtureTs,
  type SlackFixtureTeam,
  type SlackWebFixture,
} from '../connectors/slack/browser/__fixtures__/slackWeb';
import { runSlackSpec, slackTsFromMs, SLACK_CATCHUP_OVERLAP_MS, type SlackSourceSpec } from './slackSourceDriver';

const NOW = Date.now();
const HOUR = 3_600_000;
let server: FixturePageServer;
let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let workDir: string;
let fixture: SlackWebFixture;
let teams: SlackFixtureTeam[];
let page: Page;
let db: Db;

beforeAll(async () => {
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-static-pages'), {
    route: (request) => fixture.route(request),
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-slack-driver-browser-'));
  chromium = await startTestChromium({ profileDir });
  browser = await attachBrowser(chromium.endpoint);
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await chromium?.stop();
  await server?.close();
  rmSync(profileDir, { recursive: true, force: true });
});

beforeEach(async () => {
  teams = [{ team: 'T0001', user: 'U0001', name: 'Acme' }];
  fixture = createSlackWebFixture({
    teams: () => teams,
    now: NOW,
    emojiOrigin: () => server.origins('slack').app.emoji!,
  });
  page = (await browser.newPage()).page;
  db = open(':memory:');
  workDir = mkdtempSync(join(tmpdir(), 'brief-slack-driver-work-'));
  return async () => {
    db.close();
    rmSync(workDir, { recursive: true, force: true });
    await page.close().catch(() => undefined);
  };
});

function harness() {
  const a = activateSlack(db, {
    teamId: 'T0001',
    userId: 'U0001',
    teamName: 'Acme',
    teamUrl: 'https://acme.slack.com/',
    enterpriseId: null,
    windowDays: 30,
    now: NOW,
  });
  let held = new SlackHeldWorkspace();
  const spec = (step: SlackSourceSpec['step']): SlackSourceSpec => ({
    kind: 'slack',
    sourceAccount: { id: a.id, key: a.key, generation: a.generation },
    storeDir: join(workDir, 'work'),
    storeEpoch: a.storeEpoch,
    step,
    browser: { endpoint: '', account: { provider: 'slack', accountKey: a.key }, origins: server.origins('slack') },
  });
  let clock = NOW;
  const messages: string[] = [];
  const run = (step: SlackSourceSpec['step']) =>
    runSlackSpec(db, spec(step), {
      signal: new AbortController().signal,
      region: 'US',
      filesRoot: join(workDir, 'files'),
      now: () => clock,
      sleep: async () => undefined,
      workspaceSource: createSlackBrowserWorkspaceSource(page, {
        origins: server.origins('slack'),
        pacer: { beforeRequest: async () => undefined, throttled: () => undefined, succeeded: () => undefined },
        signal: new AbortController().signal,
        team: 'T0001',
        user: 'U0001',
        held,
        now: () => clock,
        sleep: async () => undefined,
      }),
      beforeAccept: async (envelope: SourceEnvelope) => {
        for (const m of 'mutations' in envelope ? envelope.mutations : [])
          if (m.type === 'upsert' && m.payload.source === 'slack' && m.payload.type === 'message')
            messages.push(m.payload.nativeKey);
      },
    });
  return {
    a,
    run,
    messages,
    tick: (ms: number) => void (clock += ms),
    held: () => held,
    /** A new worker: it holds nothing of what an earlier worker read. */
    restart: () => void (held = new SlackHeldWorkspace()),
  };
}

/** The `conversations.history` requests of one conversation so far. */
const historyOf = (channel: string): number =>
  fixture.apiCalls().filter((c) => c.method === 'conversations.history' && c.channel === channel).length;

/**
 * An earlier walk of these conversations wrote pages that Brief did not import (a yield cut the import short), and the
 * worker then restarted: the next check plans an import only, and the browser source must read the owed pages first.
 */
function owe(accountId: string, ids: readonly string[], since: string): void {
  for (const id of ids)
    markSlackWalkProgress(db, accountId, id, { oldest: null, newest: null, latest: null, importSince: since }, NOW);
}

describe('the Slack driver with the browser workspace source (task 8.5)', () => {
  it('imports 2 conversations and 1 thread from the client pages, and resumes from the oldest timestamp', async () => {
    const h = harness();
    expect((await h.run('catalog')).accountOutcomes).toBeUndefined();
    setSlackSelection(
      db,
      h.a.id,
      ['C1001', 'D1001'].map((conversationId) => ({ conversationId, selected: true })),
      NOW,
    );
    const first = await h.run('check');
    expect(first.accountOutcomes).toBeUndefined();
    const general = fixture.workspace('T0001').messages.get('C1001')!;
    const dm = fixture.workspace('T0001').messages.get('D1001')!;
    expect(new Set(h.messages)).toEqual(
      new Set([
        ...general.map((m) => slackMessageKey('C1001', m.ts)),
        ...dm.map((m) => slackMessageKey('D1001', m.ts)),
      ]),
    );
    // The thread's reply is a record of its own, in its thread.
    const reply = general.find((m) => m.thread_ts && m.thread_ts !== m.ts)!;
    expect(readSourceRecords(db, h.a.id, [slackMessageKey('C1001', reply.ts)]).size).toBe(1);
    for (const id of ['C1001', 'D1001']) expect(slackConversation(db, h.a.id, id)?.reached_window).toBe(1);
    const window = slackTsFromMs(NOW - 30 * 86_400_000);
    const firstWalk = fixture.apiCalls().filter((c) => c.method === 'conversations.history');
    expect(firstWalk.map((c) => [c.channel, c.oldest])).toEqual([
      ['D1001', window],
      ['C1001', window],
      // The Slackbot DM of the fixture has no message: it is walked last.
      ['D1002', window],
    ]);
    // No mark-read, presence or listing method was ever called.
    expect(
      fixture.methodsOf('T0001').filter((m) => /mark|presence|\.list$/.test(m) && m !== 'users.channelSections.list'),
    ).toEqual([]);

    // A new DM message: the next check walks from its own newest point less the overlap, never from the window.
    const newest = slackConversation(db, h.a.id, 'D1001')!.walked_newest!;
    const late = fixtureTs(NOW, HOUR, 500);
    fixture.add('T0001', 'D1001', { ts: late, user: 'U0002', text: 'See you there' });
    h.tick(60_000);
    const before = fixture.apiCalls().length;
    await h.run('check');
    const again = fixture
      .apiCalls()
      .slice(before)
      .filter((c) => c.method === 'conversations.history');
    const from = slackTsFromMs(Number(newest.split('.')[0]) * 1000 - SLACK_CATCHUP_OVERLAP_MS);
    expect(again.map((c) => [c.channel, c.oldest])).toEqual([['D1001', from]]);
    expect(h.messages).toContain(slackMessageKey('D1001', late));
  });

  it('a lost session stops the workspace as Sign-in needed and keeps every record', async () => {
    const h = harness();
    await h.run('catalog');
    setSlackSelection(db, h.a.id, [{ conversationId: 'D1001', selected: true }], NOW);
    await h.run('check');
    const held = fixture
      .workspace('T0001')
      .messages.get('D1001')!
      .map((m) => slackMessageKey('D1001', m.ts));
    const live = () => [...readSourceRecords(db, h.a.id, held).values()].filter((r) => r.state === 'live').length;
    expect(live()).toBe(held.length);
    // The workspace's administrator signs the user out.
    teams = [];
    h.tick(10 * 60_000);
    await expect(h.run('check')).rejects.toBeInstanceOf(BrowserSignInNeededError);
    expect(slackAccount(db, h.a.id)?.session_lost_at).not.toBeNull();
    expect(live()).toBe(held.length);
  });

  // Value: protects=a conversation Slack refuses in an import-only run keeps its owed range (import_since), waits out its backoff with no Slack request, is read again after it, and does not stop the other conversations or put the account in needs-update; fails_when=prepareImport swallows the refusal and the import clears import_since; why_new=second review pass 2026-12-07 (prepareImport swallows a refusal), owner decision 2026-12-07; seam=none
  it('a refusal before an import keeps the owed range, waits out its backoff and is read again after it', async () => {
    const h = harness();
    await h.run('catalog');
    setSlackSelection(
      db,
      h.a.id,
      ['C1001', 'D1001'].map((conversationId) => ({ conversationId, selected: true })),
      NOW,
    );
    await h.run('check');
    const owed = slackTsFromMs(NOW - 2 * 86_400_000);
    owe(h.a.id, ['C1001', 'D1001'], owed);
    h.restart();
    // The user left the DM's conversation: Slack answers `not_in_channel`.
    const dm = fixture.workspace('T0001').conversations.find((c) => c.id === 'D1001')!;
    dm.member = false;
    h.tick(60_000);
    expect((await h.run('check')).accountOutcomes).toBeUndefined();
    const refused = slackConversation(db, h.a.id, 'D1001')!;
    expect([refused.import_since, refused.failure_code, refused.failure_count]).toEqual([owed, 'not_in_channel', 1]);
    // The other conversation of the workspace was read and imported.
    expect(slackConversation(db, h.a.id, 'C1001')!.import_since).toBeNull();

    // During the backoff: no Slack request for it, and the range stays owed.
    h.tick(10 * 60_000);
    const during = historyOf('D1001');
    expect((await h.run('check')).accountOutcomes).toBeUndefined();
    expect(historyOf('D1001')).toBe(during);
    expect(slackConversation(db, h.a.id, 'D1001')!.import_since).toBe(owed);

    // After the backoff Slack answers again: the owed range is read and imported, and the refusal ends.
    dm.member = true;
    h.tick(SLACK_REFUSED_BACKOFF_MS);
    expect((await h.run('check')).accountOutcomes).toBeUndefined();
    expect(historyOf('D1001')).toBeGreaterThan(during);
    const after = slackConversation(db, h.a.id, 'D1001')!;
    expect([after.import_since, after.failed_at, after.failure_count]).toEqual([null, null, null]);
  });

  // Value: protects=a conversation that no longer exists (channel_not_found) ends an import-only run cleanly as unavailable, keeps its owed range and is not read again at every check; fails_when=the gone conversation's import clears its owed range, or it is retried at each check; why_new=second review pass 2026-12-07; seam=none
  it('a conversation that no longer exists before an import becomes unavailable and is not read again', async () => {
    const h = harness();
    await h.run('catalog');
    setSlackSelection(
      db,
      h.a.id,
      ['C1001', 'D1001'].map((conversationId) => ({ conversationId, selected: true })),
      NOW,
    );
    await h.run('check');
    const owed = slackTsFromMs(NOW - 2 * 86_400_000);
    owe(h.a.id, ['C1001'], owed);
    h.restart();
    const w = fixture.workspace('T0001');
    w.conversations.splice(
      w.conversations.findIndex((c) => c.id === 'C1001'),
      1,
    );
    h.tick(60_000);
    expect((await h.run('check')).accountOutcomes).toBeUndefined();
    const gone = slackConversation(db, h.a.id, 'C1001')!;
    expect(gone.unavailable_at).not.toBeNull();
    expect([gone.import_since, gone.failure_count]).toEqual([owed, null]);
    const before = historyOf('C1001');
    h.tick(2 * SLACK_REFUSED_BACKOFF_MS);
    await h.run('check');
    expect(historyOf('C1001')).toBe(before);
  });
});

// Value: protects=quiet channel recovery; fails_when=unchanged history skips legacy bodies; why_new=structured-only; seam=browser plus driver
it('recovers an empty message from section blocks after restart, then rejects an empty replay', async () => {
  const h = harness();
  await h.run('catalog');
  setSlackSelection(db, h.a.id, [{ conversationId: 'C1001', selected: true }], NOW);
  const msg = fixture
    .workspace('T0001')
    .messages.get('C1001')!
    .find((m) => !m.thread_ts)!;
  msg.text = '';
  await h.run('check');
  const body = () =>
    db.prepare("SELECT body FROM slack_messages WHERE conversation_id='C1001' AND ts=?").pluck().get(msg.ts);
  expect(body()).toBe('');
  const parties = () =>
    db
      .prepare(
        "SELECT sender_name,participants_json,members_json FROM slack_messages WHERE conversation_id='C1001' AND ts=?",
      )
      .get(msg.ts);
  const original = parties();
  expect(original).toMatchObject({ sender_name: expect.any(String) });
  Object.assign(msg, { blocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'Restored section' } }] });
  h.restart();
  h.tick(HOUR);
  await h.run('check');
  expect(body()).toBe('Restored section');
  expect(parties()).toEqual(original);
  Object.assign(msg, { blocks: [] });
  h.restart();
  h.tick(HOUR);
  owe(h.a.id, ['C1001'], msg.ts);
  await h.run('check');
  expect(body()).toBe('Restored section');
});

// Value: protects=deferred recovery; fails_when=an omitted timestamp is forgotten; why_new=legacy without prior retry; seam=fixture
it('keeps a missing legacy candidate due after advancing the repair cursor', async () => {
  const h = harness();
  await h.run('catalog');
  setSlackSelection(db, h.a.id, [{ conversationId: 'C1001', selected: true }], NOW);
  const list = fixture.workspace('T0001').messages.get('C1001')!;
  const msg = list.find((m) => !m.thread_ts)!;
  msg.text = '';
  await h.run('check');
  list.splice(list.indexOf(msg), 1);
  h.restart();
  h.tick(HOUR);
  await h.run('check');
  expect(
    db
      .prepare('SELECT count(*) FROM source_set_aside_items WHERE item_key=?')
      .pluck()
      .get(slackMessageKey('C1001', msg.ts)),
  ).toBe(1);
});

// Value: protects=historical party evidence; fails_when=targeted imports lose their sender; why_new=live repair; seam=driver
it('reconciles a lost sender on the same edit and leaves a healthy empty replay unchanged', async () => {
  const h = harness();
  await h.run('catalog');
  setSlackSelection(db, h.a.id, [{ conversationId: 'C1001', selected: true }], NOW);
  const msg = fixture
    .workspace('T0001')
    .messages.get('C1001')!
    .find((m) => !m.thread_ts)!;
  msg.text = '';
  await h.run('check');
  const key = slackMessageKey('C1001', msg.ts);
  const stored = () =>
    db
      .prepare(
        'SELECT r.revision,m.sender_name FROM slack_messages m JOIN source_records r ON r.id=m.record_id WHERE r.native_key=?',
      )
      .get(key);
  const original = stored();
  h.restart();
  h.tick(HOUR);
  await h.run('check');
  expect(stored()).toEqual(original);
  // Reproduce an older exact-time read without directory context, in the isolated fixture.
  const record = readSourceRecords(db, h.a.id, [key]).get(key)!;
  const value = slackRepository.readStored(db, record)!;
  const payload = value.payload;
  if (payload.source !== 'slack' || payload.type !== 'message' || !payload.sender)
    throw Error('missing fixture sender');
  payload.sender.name = null;
  for (const p of payload.participants) p.party.name = null;
  const damaged = { ...record, revision: record.revision + 1, input_hash: 'legacy', payload_hash: 'legacy' };
  db.transaction(() => {
    putSourceRecord(db, damaged);
    slackRepository.write(db, damaged, value);
    captureSourceVersion(db, damaged, value, NOW);
  })();
  expect(stored()).toMatchObject({ sender_name: null });
  h.restart();
  h.tick(HOUR);
  await h.run('check');
  expect(stored()).toEqual({ ...(original as object), revision: damaged.revision + 1 });
  h.restart();
  h.tick(HOUR);
  await h.run('check');
  expect(stored()).toMatchObject({ revision: damaged.revision + 1 });
});

// Value: protects=sender metadata; fails_when=due retry republishes a cached sibling without a directory; why_new=second cycle; seam=browser
it('limits a due retry to its timestamp even with a later repair still in memory', async () => {
  const h = harness();
  await h.run('catalog');
  setSlackSelection(db, h.a.id, [{ conversationId: 'C1001', selected: true }], NOW);
  const list = [...fixture.workspace('T0001').messages.get('C1001')!].sort((a, b) => a.ts.localeCompare(b.ts));
  const first = list[0]!,
    later = list.at(-1)!;
  expect(first.ts < later.ts).toBe(true);
  first.text = '';
  later.text = '';
  Object.assign(later, { user: 'U0002' });
  await h.run('check');
  const key = slackMessageKey('C1001', later.ts);
  const held = () =>
    db
      .prepare(
        'SELECT r.revision,m.sender_name FROM slack_messages m JOIN source_records r ON r.id=m.record_id WHERE r.native_key=?',
      )
      .get(key);
  const before = held();
  expect(before).toMatchObject({ sender_name: expect.any(String) });
  Object.assign(first, { blocks: [{ type: 'unknown' }] });
  h.restart();
  h.tick(HOUR);
  await h.run('check');
  expect(held()).toEqual(before);
  h.messages.length = 0;
  h.tick(2 * HOUR);
  await h.run('check');
  expect(
    db
      .prepare('SELECT tries FROM source_set_aside_items WHERE item_key=?')
      .pluck()
      .get(slackMessageKey('C1001', first.ts)),
  ).toBe(2);
  expect(held()).toEqual(before);
  expect(h.messages).not.toContain(key);
});
