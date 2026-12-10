import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { attachBrowser, type AttachedBrowser, type Page } from '../../../shared/node/browser-session/attach';
import type { Pacer } from '../../../shared/node/browser-session/pacing';
import { startTestChromium, type TestChromium } from '../../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../../../shared/node/browser-session/testing/fixturePageServer';
import type { BrowserAccountState } from '../../../shared/web/browserSession';
import type { SlackSendExecution } from '../../../shared/web/slackSend';
import { SlackError } from '../errors';
import { SlackHeldWorkspace } from '../held-workspace';
import {
  assertSlackWriteCall,
  createSlackBrowserWriteClient,
  SLACK_WRITE_METHODS,
  type SlackConversationInfo,
} from './writeClient';
import { createSlackWebFixture, type SlackFixtureTeam, type SlackWebFixture } from './__fixtures__/slackWeb';

let server: FixturePageServer;
let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let fixture: SlackWebFixture;
let teams: SlackFixtureTeam[];
let page: Page;

/** A web API method whose calls the server never answers: they end only when the page gives them up. */
let stuck: string | null = null;

beforeAll(async () => {
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-static-pages'), {
    route: (request) =>
      stuck && request.path.startsWith(`/api/${stuck}`)
        ? new Promise<undefined>((resolve) => request.closed?.addEventListener('abort', () => resolve(undefined)))
        : fixture.route(request),
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-slack-writer-'));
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
  stuck = null;
  teams = [{ team: 'T0001', user: 'U0001', name: 'Acme' }];
  fixture = createSlackWebFixture({ teams: () => teams });
  page = (await browser.newPage()).page;
  return async () => {
    await page.close().catch(() => undefined);
  };
});

const pacer: Pacer = { beforeRequest: async () => undefined, throttled: () => undefined, succeeded: () => undefined };

function writer(o: { state?: BrowserAccountState; held?: SlackHeldWorkspace; callTimeoutMs?: number } = {}) {
  return createSlackBrowserWriteClient(page, {
    origins: server.origins('slack'),
    pacer,
    signal: new AbortController().signal,
    team: 'T0001',
    user: 'U0001',
    confirmTimeoutMs: 1_500,
    ...(o.callTimeoutMs ? { callTimeoutMs: o.callTimeoutMs } : {}),
    ...(o.state ? { sessionState: () => o.state! } : {}),
    ...(o.held ? { held: o.held } : {}),
  });
}

function execution(o: { conversation?: string; parent?: string | null; text?: string } = {}): SlackSendExecution {
  return {
    id: randomUUID(),
    accountId: 'acct',
    teamId: 'T0001',
    selfId: 'U0001',
    draftId: 'd',
    revision: 1,
    action: 'send',
    predecessorId: null,
    nativeConversationId: o.conversation ?? 'D1001',
    parentId: o.parent ?? null,
    body: o.text ?? 'On my way',
    composition: null,
    payload: o.text ?? 'On my way',
    payloadDigest: 'digest',
    clientMessageId: randomUUID(),
    state: 'dispatching',
    error: null,
    retryAfter: null,
    receipt: null,
    published: false,
    createdAt: 1,
    updatedAt: 1,
    authorizationId: randomUUID(),
    dispatchedAt: Date.now(),
  } as unknown as SlackSendExecution;
}

const posts = () => fixture.methodsOf('T0001').filter((m) => m === 'chat.postMessage').length;

describe('Slack browser write client (D1, D6)', () => {
  it('pins the reviewed write methods and refuses every other method', () => {
    expect([...SLACK_WRITE_METHODS]).toEqual([
      'auth.test',
      'conversations.info',
      'chat.postMessage',
      'conversations.history',
      'conversations.replies',
      'reactions.add',
      'reactions.remove',
      'reactions.get',
    ]);
    for (const method of ['chat.update', 'chat.delete', 'conversations.mark', 'files.upload', 'conversations.create'])
      expect(() => assertSlackWriteCall('POST', `/api/${method}`)).toThrow(SlackError);
  });

  it('confirms a post from the conversation history, once', async () => {
    const send = execution();
    const w = writer();
    const outcome = await w.sendText(send);
    expect(outcome.state).toBe('acknowledged');
    const posted = fixture.posts('T0001');
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ text: 'On my way', client_msg_id: send.clientMessageId });
    expect(outcome).toMatchObject({
      receipt: { conversationId: 'D1001', ts: posted[0]!.ts, threadTs: null, clientMessageId: send.clientMessageId },
    });
    expect(w.providerMessage(send.clientMessageId)).toMatchObject({ ts: posted[0]!.ts, user: 'U0001' });
    const methods = fixture.methodsOf('T0001');
    expect(methods.indexOf('conversations.info')).toBeLessThan(methods.indexOf('chat.postMessage'));
    expect(methods.slice(methods.indexOf('chat.postMessage') + 1)).toContain('conversations.history');
  });

  it('confirms a thread reply from the thread', async () => {
    const parent = fixture
      .workspace('T0001')
      .messages.get('C1001')!
      .find((m) => m.thread_ts === m.ts)!;
    const outcome = await writer().sendText(execution({ conversation: 'C1001', parent: parent.ts, text: 'Agreed' }));
    expect(outcome).toMatchObject({ state: 'acknowledged', receipt: { threadTs: parent.ts } });
    expect(fixture.methodsOf('T0001')).toContain('conversations.replies');
  });

  it('a conversation mismatch is not sent', async () => {
    fixture.setConversationAlias('D1001', 'C1001');
    const outcome = await writer().sendText(execution());
    expect(outcome).toEqual({ state: 'rejected', code: 'browser-conversation-mismatch' });
    expect(posts()).toBe(0);
    expect(fixture.stateChanges()).toBe(0);
  });

  it('a narrow conversation check reads the IM back and refuses any other conversation before dispatch', async () => {
    const dm = fixture.workspace('T0001').conversations.find((c) => c.id === 'D1001')!;
    const seen: unknown[] = [];
    const narrow = (accept: (c: SlackConversationInfo) => boolean) =>
      createSlackBrowserWriteClient(page, {
        origins: server.origins('slack'),
        pacer,
        signal: new AbortController().signal,
        team: 'T0001',
        user: 'U0001',
        confirmTimeoutMs: 1_500,
        acceptConversation: (c) => {
          seen.push(c);
          return accept(c);
        },
      });
    const refused = await narrow(() => false).sendText(execution());
    expect(refused).toEqual({ state: 'rejected', code: 'browser-conversation-mismatch' });
    expect(posts()).toBe(0);
    expect(seen[0]).toMatchObject({ id: 'D1001', is_im: true, user: dm.user });
    expect(seen[0]).not.toHaveProperty('is_member');
    const sent = await narrow((c) => c.is_im === true && c.user === dm.user).sendText(execution());
    expect(sent.state).toBe('acknowledged');
    expect(posts()).toBe(1);
  });

  it('a session that is not connected sends nothing', async () => {
    expect(await writer({ state: 'needs-update' }).sendText(execution())).toEqual({
      state: 'rejected',
      code: 'browser-needs-update',
    });
    expect(await writer({ state: 'sign-in-needed' }).sendText(execution())).toEqual({
      state: 'rejected',
      code: 'invalid-auth',
    });
    expect(fixture.calls()).toEqual([]);
  });

  it('an uncertain post is never repeated; a delivery check by its identity confirms it later', async () => {
    const lost = execution();
    fixture.setPostOutcome('lost');
    const w = writer();
    expect(await w.sendText(lost)).toEqual({ state: 'uncertain', code: 'slack-send-response-lost' });
    expect(posts()).toBe(1);
    const check = await w.sendStatus({
      teamId: 'T0001',
      selfId: 'U0001',
      conversationId: 'D1001',
      threadTs: null,
      clientMessageId: lost.clientMessageId,
      ts: null,
      dispatchedAt: lost.dispatchedAt,
    });
    expect(check).toMatchObject({ state: 'confirmed', receipt: { clientMessageId: lost.clientMessageId } });
    expect(posts()).toBe(1);

    // Applied but never shown: not confirmed in time, uncertain, and still 1 dispatch.
    fixture.setPostOutcome('hidden');
    const hidden = execution({ text: 'Hidden' });
    expect(await w.sendText(hidden)).toEqual({ state: 'uncertain', code: 'slack-send-unconfirmed' });
    expect(posts()).toBe(2);
  });

  it('Slack’s refusal and a rate limit are definite non-dispatch', async () => {
    fixture.setPostOutcome('refused');
    expect(await writer().sendText(execution())).toEqual({ state: 'rejected', code: 'channel_not_found' });
    fixture.setPostOutcome('ratelimited');
    const before = Date.now();
    const limited = await writer().sendText(execution());
    // Slack's 30 seconds, as the time before which Retry is refused.
    expect(limited).toMatchObject({ state: 'rejected', code: 'ratelimited' });
    const retryAfter = (limited as { retryAfter: number }).retryAfter;
    expect(retryAfter).toBeGreaterThanOrEqual(before + 30_000);
    expect(retryAfter).toBeLessThanOrEqual(Date.now() + 30_000);
    expect(fixture.posts('T0001')).toHaveLength(0);
  });

  it('confirms a reaction from the message’s reactions and keeps the message for the read-back import', async () => {
    const held = new SlackHeldWorkspace();
    const w = writer({ held });
    const target = fixture.workspace('T0001').messages.get('D1001')![0]!;
    const request = {
      teamId: 'T0001',
      selfId: 'U0001',
      conversationId: 'D1001',
      messageTs: target.ts,
      name: 'party',
      action: 'add' as const,
      requestId: randomUUID(),
      authorizationId: randomUUID(),
    };
    expect(await w.react(request)).toEqual({ state: 'confirmed', mirror: 'fresh' });
    expect(fixture.reactions('T0001', 'D1001', target.ts)).toEqual([{ name: 'party', users: ['U0001'] }]);
    expect(JSON.parse(held.view().chatMentionMessage('D1001', target.ts, 'U0001')!.reactions!)).toEqual([
      { name: 'party', users: ['U0001'], count: 1 },
    ]);
    expect(await w.reactionStatus(request)).toEqual({ state: 'read', mirror: 'fresh' });
    expect(await w.react({ ...request, action: 'remove', requestId: randomUUID() })).toEqual({
      state: 'confirmed',
      mirror: 'fresh',
    });
    expect(fixture.reactions('T0001', 'D1001', target.ts)).toEqual([]);
    expect(fixture.stateChanges()).toBe(2);
  });

  // Value: protects=a post or a reaction whose request never completes ends uncertain at the call's time limit, dispatched exactly once and never again, so the account's page lease is released; fails_when=the write waits for ever, reports not sent, or dispatches again; why_new=second review pass 2026-12-07 (postOnce has no timeout); seam=fixture pages
  it('a post or a reaction that never answers is uncertain, with exactly 1 dispatch', async () => {
    const dispatches = (method: string): number =>
      server.requests().filter((r) => r.path.startsWith(`/api/${method}`)).length;
    const w = writer({ callTimeoutMs: 400 });
    stuck = 'chat.postMessage';
    const before = dispatches('chat.postMessage');
    expect(await w.sendText(execution())).toEqual({ state: 'uncertain', code: 'slack-send-response-lost' });
    expect(dispatches('chat.postMessage') - before).toBe(1);
    expect(fixture.posts('T0001')).toHaveLength(0);

    stuck = 'reactions.add';
    const target = fixture.workspace('T0001').messages.get('D1001')![0]!;
    const reactions = dispatches('reactions.add');
    const outcome = await w.react({
      teamId: 'T0001',
      selfId: 'U0001',
      conversationId: 'D1001',
      messageTs: target.ts,
      name: 'party',
      action: 'add',
      requestId: randomUUID(),
      authorizationId: randomUUID(),
    });
    expect(outcome).toEqual({ state: 'uncertain' });
    expect(dispatches('reactions.add') - reactions).toBe(1);
  }, 30_000);
});
