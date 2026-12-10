import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../../db';
import { activateSlack } from '../../db/slack/slackAccounts';
import { saveChatDraft } from '../../db/chat/chatDrafts';
import { acceptSlackSend, getSlackSendAttempt, slackSendProviderMessage } from '../../db/slack/slackSendAttempts';
import type { AttachedBrowser, Page } from '../../shared/node/browser-session/attach';
import { BrowserLeaseDeniedError } from './browserLeaseClient';
import { setSourceEnabled } from '../../db/source/sourceAccounts';
import { runSlackSendWorker } from './slackSendWorker';
import type { SlackWriteClient } from '../../connectors/slack/write-client';
let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
function fixture() {
  const a = activateSlack(db, {
    teamId: 'TTEST',
    userId: 'UME',
    teamName: 'Test',
    teamUrl: 'https://test.slack.com',
    enterpriseId: null,
    windowDays: 90,
    now: 1,
  });
  db.prepare(
    "INSERT INTO slack_conversations(account_id,conversation_id,kind,name,updated_at) VALUES(?,'DTEST','im','Slackbot',1)",
  ).run(a.id);
  const draft = saveChatDraft(
    db,
    {
      target: { source: 'slack', accountId: a.id, nativeConversationId: 'DTEST', parentId: null, recipients: [] },
      body: 'Hello',
      revision: 0,
    },
    2,
  );
  const requestId = randomUUID(),
    attempt = acceptSlackSend(db, { action: 'send', draftId: draft.id, revision: draft.revision, requestId }, 3);
  const spec = {
    kind: 'slack' as const,
    sourceAccount: { id: a.id, key: a.key, generation: a.generation },
    storeDir: '/owned/store',
    storeEpoch: a.storeEpoch,
    step: 'check' as const,
    browser: {
      endpoint: 'ws://127.0.0.1:1/devtools/browser/x',
      account: { provider: 'slack' as const, accountKey: a.key },
      origins: {
        signIn: 'https://slack.com',
        app: { client: 'https://app.slack.com' },
        siteDataDomains: ['slack.com'],
      },
    },
  };
  return { a, attempt, requestId, spec };
}
it('claims one authorization, persists uncertainty on response loss and never retries on recovery', async () => {
  const f = fixture(),
    post = vi.fn().mockRejectedValue(new Error('private provider text'));
  const opts = {
    signal: new AbortController().signal,
    client: { sendText: post, sendStatus: vi.fn() },
    publish: vi.fn(),
  };
  await runSlackSendWorker(
    db,
    { action: 'execute', attemptId: f.attempt.id, authorizationId: f.requestId },
    f.spec,
    opts,
  );
  expect(getSlackSendAttempt(db, f.attempt.id)).toMatchObject({
    state: 'uncertain',
    error: 'slack-send-response-lost',
  });
  await runSlackSendWorker(db, { action: 'recover', attemptId: f.attempt.id }, f.spec, opts);
  expect(post).toHaveBeenCalledTimes(1);
});
it('refuses a disabled account before any post and leaves evidence readable', async () => {
  const f = fixture(),
    post = vi.fn();
  setSourceEnabled(db, f.a.id, false);
  await expect(
    runSlackSendWorker(db, { action: 'execute', attemptId: f.attempt.id, authorizationId: f.requestId }, f.spec, {
      signal: new AbortController().signal,
      client: { sendText: post, sendStatus: vi.fn() },
      publish: vi.fn(),
    }),
  ).rejects.toThrow();
  expect(post).not.toHaveBeenCalled();
});
it('acknowledges durable identity even when publication fails and treats a status miss as inconclusive', async () => {
  const f = fixture(),
    receipt = {
      teamId: 'TTEST',
      selfId: 'UME',
      conversationId: 'DTEST',
      threadTs: null,
      ts: '123.000001',
      clientMessageId: f.attempt.clientMessageId,
    };
  const client = {
    sendText: vi.fn().mockResolvedValue({ state: 'acknowledged', receipt }),
    sendStatus: vi.fn().mockResolvedValue({ state: 'not-found' }),
  };
  const publish = vi.fn().mockRejectedValue(new Error('local failure'));
  const opts = { signal: new AbortController().signal, client, publish };
  await runSlackSendWorker(
    db,
    { action: 'execute', attemptId: f.attempt.id, authorizationId: f.requestId },
    f.spec,
    opts,
  );
  expect(getSlackSendAttempt(db, f.attempt.id)).toMatchObject({ state: 'acknowledged', published: false, receipt });
  expect(client.sendText).toHaveBeenCalledTimes(1);
  expect(publish).toHaveBeenCalledTimes(1);
});
it('a fake SlackWriteClient confirms 1 send through the write seam (add-browser-session-sources D14, task 8.3)', async () => {
  const f = fixture();
  const receipt = {
    teamId: 'TTEST',
    selfId: 'UME',
    conversationId: 'DTEST',
    threadTs: null,
    ts: '124.000001',
    clientMessageId: f.attempt.clientMessageId,
  };
  const sent: string[] = [];
  const client: SlackWriteClient = {
    sendText: async (input) => {
      sent.push(input.payload);
      return { state: 'acknowledged', receipt };
    },
    sendStatus: async () => ({ state: 'not-found' }),
    react: async () => ({ state: 'rejected', code: 'usage' }),
    reactionStatus: async () => ({ state: 'unavailable' }),
  };
  const publish = vi.fn().mockResolvedValue(undefined);
  const attempt = await runSlackSendWorker(
    db,
    { action: 'execute', attemptId: f.attempt.id, authorizationId: f.requestId },
    f.spec,
    { signal: new AbortController().signal, client, publish },
  );
  expect(attempt).toMatchObject({ state: 'acknowledged', receipt });
  expect(sent).toEqual(['Hello']);
  expect(publish).toHaveBeenCalledTimes(1);
});

describe('the browser path of the send worker (add-browser-session-sources task 8.6)', () => {
  const browserSpec = (f: ReturnType<typeof fixture>) => f.spec;
  /** A lease port that grants at once, or that waits for `gate` and then grants or denies. */
  function lease(o: { gate?: Promise<'grant' | 'deny'> } = {}) {
    const released: string[] = [];
    const port = {
      async acquire() {
        if (o.gate && (await o.gate) === 'deny') throw new BrowserLeaseDeniedError('not-usable');
        return { requestId: 'lease-1', targetId: 'target-1', endpoint: 'ws://127.0.0.1:1/devtools/browser/x' };
      },
      release: (id: string) => void released.push(id),
    };
    const attach = async () =>
      ({ pageByTarget: async () => ({}) as Page, close: async () => undefined }) as unknown as AttachedBrowser;
    return { port, attach, released };
  }

  it('sends in the leased page, keeps the provider’s message for publication and releases the lease', async () => {
    const f = fixture();
    const raw = {
      type: 'message',
      ts: '125.000001',
      user: 'UME',
      text: 'Hello',
      client_msg_id: f.attempt.clientMessageId,
    };
    const client = {
      sendText: vi.fn(async () => ({
        state: 'acknowledged' as const,
        receipt: {
          teamId: 'TTEST',
          selfId: 'UME',
          conversationId: 'DTEST',
          threadTs: null,
          ts: '125.000001',
          clientMessageId: f.attempt.clientMessageId,
        },
      })),
      sendStatus: vi.fn(),
      providerMessage: () => raw,
    };
    const l = lease();
    const publish = vi.fn().mockResolvedValue(undefined);
    const attempt = await runSlackSendWorker(
      db,
      { action: 'execute', attemptId: f.attempt.id, authorizationId: f.requestId },
      browserSpec(f),
      {
        signal: new AbortController().signal,
        lease: { port: l.port, attach: l.attach },
        browserClient: () => client,
        publish,
      },
    );
    expect(attempt.state).toBe('acknowledged');
    expect(client.sendText).toHaveBeenCalledTimes(1);
    expect(slackSendProviderMessage(db, f.attempt.id)).toEqual(raw);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(l.released).toEqual(['lease-1']);
  });

  it('Disconnect fences a send that waits for its lease: nothing is claimed or sent', async () => {
    const f = fixture();
    let open: (v: 'grant' | 'deny') => void = () => undefined;
    const l = lease({ gate: new Promise((resolve) => (open = resolve)) });
    const client = { sendText: vi.fn(), sendStatus: vi.fn(), providerMessage: () => null };
    const running = runSlackSendWorker(
      db,
      { action: 'execute', attemptId: f.attempt.id, authorizationId: f.requestId },
      browserSpec(f),
      { signal: new AbortController().signal, lease: { port: l.port, attach: l.attach }, browserClient: () => client },
    );
    setSourceEnabled(db, f.a.id, false);
    open('deny');
    await expect(running).rejects.toBeInstanceOf(BrowserLeaseDeniedError);
    expect(client.sendText).not.toHaveBeenCalled();
    expect(getSlackSendAttempt(db, f.attempt.id)?.state).toBe(f.attempt.state);
  });

  it('an uncertain send stays uncertain: recovery only checks, and a Disconnect keeps the outcome', async () => {
    const f = fixture();
    const client = {
      sendText: vi.fn().mockResolvedValue({ state: 'uncertain', code: 'slack-send-response-lost' }),
      sendStatus: vi.fn().mockResolvedValue({ state: 'not-found' }),
      providerMessage: () => null,
    };
    const l = lease();
    const o = {
      signal: new AbortController().signal,
      lease: { port: l.port, attach: l.attach },
      browserClient: () => client,
      publish: vi.fn(),
    };
    await runSlackSendWorker(
      db,
      { action: 'execute', attemptId: f.attempt.id, authorizationId: f.requestId },
      browserSpec(f),
      o,
    );
    expect(getSlackSendAttempt(db, f.attempt.id)?.state).toBe('uncertain');
    await runSlackSendWorker(db, { action: 'check', attemptId: f.attempt.id }, browserSpec(f), o);
    expect(client.sendStatus).toHaveBeenCalledTimes(1);
    setSourceEnabled(db, f.a.id, false);
    await expect(
      runSlackSendWorker(db, { action: 'check', attemptId: f.attempt.id }, browserSpec(f), o),
    ).rejects.toThrow('slack-send-disconnected');
    expect(client.sendText).toHaveBeenCalledTimes(1);
    expect(getSlackSendAttempt(db, f.attempt.id)?.state).toBe('uncertain');
  });
});
