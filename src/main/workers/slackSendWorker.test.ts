import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { open, type Db } from '../../db';
import { activateSlack } from '../../db/slack/slackAccounts';
import { saveChatDraft } from '../../db/chat/chatDrafts';
import { acceptSlackSend, getSlackSendAttempt } from '../../db/slack/slackSendAttempts';
import { setSourceEnabled } from '../../db/source/sourceAccounts';
import { runSlackSendWorker } from './slackSendWorker';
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
    binaryPath: '/owned/helper',
    session: { token: 'fixture', cookie: 'fixture' },
    step: 'check' as const,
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
