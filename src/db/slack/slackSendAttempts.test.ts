import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { open, type Db } from '../index';
import { activateSlack } from './slackAccounts';
import { seedRecord } from '../rag/testing';
import { discardChatDraft, getChatDraft, saveChatDraft } from '../chat/chatDrafts';
import { removeChatAccountState } from '../chat/chatRetention';
import { setSourceEnabled } from '../source/sourceAccounts';
import { beginSourceDisconnect } from '../source/sourceRetention';
import {
  acceptSlackSend,
  authorizeSlackRetry,
  cancelSlackSend,
  claimSlackSend,
  getSlackSendAttempt,
  listSlackSendAttempts,
  recoverSlackSendAttempts,
  recoverSlackSendAttempt,
  settleSlackSend,
} from './slackSendAttempts';

let db: Db;
let tempDir: string | null = null;
it('repairs only launch-held authorizations and never a fresh user action', () => {
  const f = fixture(),
    old = acceptSlackSend(db, f.request, 3);
  discardChatDraft(db, f.draft.id, f.draft.revision);
  const freshDraft = saveChatDraft(db, { target: f.target, body: 'Fresh', revision: 0 }, 5);
  const fresh = acceptSlackSend(
    db,
    { action: 'send', draftId: freshDraft.id, revision: freshDraft.revision, requestId: randomUUID() },
    6,
  );
  recoverSlackSendAttempt(db, old.id, 4, 7);
  expect(getSlackSendAttempt(db, old.id)?.state).toBe('rejected');
  expect(getSlackSendAttempt(db, fresh.id)?.state).toBe('prepared');
  authorizeSlackRetry(db, old.id, randomUUID(), 8);
  recoverSlackSendAttempt(db, old.id, 4, 9);
  expect(getSlackSendAttempt(db, old.id)?.state).toBe('prepared');
});
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => {
  db.close();
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  tempDir = null;
});
function fixture() {
  const account = activateSlack(db, {
    teamId: 'T0FIXTURE',
    userId: 'U0ME',
    teamName: 'Test',
    teamUrl: 'https://test.slack.com',
    enterpriseId: null,
    windowDays: 90,
    now: 1,
  });
  seedRecord(db, 'slack', 'send-target', { accountId: account.id });
  db.prepare(
    "INSERT INTO slack_conversations(account_id,conversation_id,kind,name,updated_at) VALUES(?,'D1','im','Ana',1)",
  ).run(account.id);
  const target = {
    source: 'slack' as const,
    accountId: account.id,
    nativeConversationId: 'D1',
    parentId: null,
    recipients: [],
  };
  const draft = saveChatDraft(db, { target, body: 'Hello', revision: 0 }, 2);
  const request = { action: 'send' as const, draftId: draft.id, revision: draft.revision, requestId: randomUUID() };
  return { account, target, draft, request };
}
it('lists the attempts of one conversation only', () => {
  const f = fixture();
  const first = acceptSlackSend(db, f.request, 3);
  expect(listSlackSendAttempts(db, { accountId: f.account.id, conversationId: 'D1' }).items.map((a) => a.id)).toEqual([
    first.id,
  ]);
  expect(listSlackSendAttempts(db, { accountId: f.account.id, conversationId: 'D2' }).items).toEqual([]);
});
it('accepts one immutable attempt for repeated clicks and refuses a second in-flight revision', () => {
  const f = fixture();
  const first = acceptSlackSend(db, f.request, 3);
  expect(acceptSlackSend(db, { ...f.request, requestId: randomUUID() }, 4).id).toBe(first.id);
  const edited = saveChatDraft(
    db,
    { id: f.draft.id, target: f.target, body: 'New text', revision: f.draft.revision },
    5,
  );
  expect(getSlackSendAttempt(db, first.id)?.body).toBe('Hello');
  expect(() => acceptSlackSend(db, { ...f.request, revision: edited.revision, requestId: randomUUID() }, 6)).toThrow(
    'slack-send-unresolved',
  );
  expect(db.prepare('SELECT count(*) n FROM slack_send_authorizations').get()).toEqual({ n: 1 });
});
it('claims exactly once, validates acknowledgements and preserves newer local text', () => {
  const f = fixture(),
    attempt = acceptSlackSend(db, f.request, 3);
  const running = claimSlackSend(db, attempt.id, f.request.requestId, 4);
  expect(running.payload).toBe('Hello');
  expect(() => claimSlackSend(db, attempt.id, f.request.requestId, 5)).toThrow('slack-send-already-claimed');
  const receipt = {
    teamId: 'T0FIXTURE',
    selfId: 'U0ME',
    conversationId: 'D1',
    threadTs: null,
    ts: '123.000001',
    clientMessageId: attempt.clientMessageId,
  };
  expect(() =>
    settleSlackSend(db, attempt.id, { state: 'acknowledged', receipt: { ...receipt, conversationId: 'DOTHER' } }, 6),
  ).toThrow('slack-send-receipt-mismatch');
  saveChatDraft(db, { id: f.draft.id, target: f.target, body: 'Keep this', revision: f.draft.revision }, 6);
  expect(settleSlackSend(db, attempt.id, { state: 'acknowledged', receipt }, 7).state).toBe('acknowledged');
  expect(getChatDraft(db, f.draft.id)?.body).toBe('Keep this');
});
it('retains unresolved evidence after draft discard and distinguishes restart before/after claim', () => {
  const f = fixture(),
    attempt = acceptSlackSend(db, f.request, 3);
  discardChatDraft(db, f.draft.id, f.draft.revision);
  expect(getSlackSendAttempt(db, attempt.id)?.body).toBe('Hello');
  expect(recoverSlackSendAttempts(db, f.account.id, 50, 4)).toBe(1);
  expect(getSlackSendAttempt(db, attempt.id)?.state).toBe('rejected');
  authorizeSlackRetry(db, attempt.id, 'safe-retry', 5);
  claimSlackSend(db, attempt.id, 'safe-retry', 6);
  recoverSlackSendAttempts(db, f.account.id, 50, 7);
  expect(getSlackSendAttempt(db, attempt.id)?.state).toBe('uncertain');
  expect(() => authorizeSlackRetry(db, attempt.id, 'unsafe-retry', 8)).toThrow('slack-send-not-retryable');
});
it('honors safe retry cooldown with the same client ID and deduplicates an explicit resend', () => {
  const f = fixture(),
    attempt = acceptSlackSend(db, f.request, 3);
  claimSlackSend(db, attempt.id, f.request.requestId, 4);
  settleSlackSend(db, attempt.id, { state: 'rejected', code: 'slack-rate-paused', retryAfter: 100 }, 5);
  expect(() => authorizeSlackRetry(db, attempt.id, 'r1', 99)).toThrow('slack-send-retry-later');
  expect(authorizeSlackRetry(db, attempt.id, 'r1', 100).clientMessageId).toBe(attempt.clientMessageId);
  claimSlackSend(db, attempt.id, 'r1', 101);
  settleSlackSend(db, attempt.id, { state: 'uncertain', code: 'slack-send-response-lost' }, 102);
  const request = {
    action: 'resend' as const,
    attemptId: attempt.id,
    draftId: f.draft.id,
    revision: f.draft.revision,
    requestId: randomUUID(),
    acknowledgeDuplicateRisk: true as const,
  };
  const successor = acceptSlackSend(db, request, 103);
  expect(successor.clientMessageId).not.toBe(attempt.clientMessageId);
  expect(acceptSlackSend(db, request, 104).id).toBe(successor.id);
  expect(getSlackSendAttempt(db, attempt.id)?.state).toBe('uncertain');
});
it('fences disabled accounts at dispatch while retained attempts remain readable', () => {
  const f = fixture(),
    attempt = acceptSlackSend(db, f.request, 3);
  setSourceEnabled(db, f.account.id, false);
  expect(() => claimSlackSend(db, attempt.id, f.request.requestId, 4)).toThrow('slack-send-disconnected');
  expect(getSlackSendAttempt(db, attempt.id)?.body).toBe('Hello');
});

it('accepts one draft revision across two database connections and permits only its original authorization to dispatch', () => {
  tempDir = mkdtempSync(join(tmpdir(), 'brief-slack-send-attempts-'));
  db.close();
  db = open(join(tempDir, 'profile.db'));
  const second = open(join(tempDir, 'profile.db'));
  try {
    const f = fixture();
    const first = acceptSlackSend(db, f.request, 3);
    const otherRequestId = randomUUID();
    const duplicate = acceptSlackSend(second, { ...f.request, requestId: otherRequestId }, 4);
    expect(duplicate.id).toBe(first.id);
    expect(duplicate.clientMessageId).toBe(first.clientMessageId);
    expect(() => claimSlackSend(second, first.id, otherRequestId, 5)).toThrow('slack-send-already-claimed');
    expect(claimSlackSend(second, first.id, f.request.requestId, 5).clientMessageId).toBe(first.clientMessageId);
    expect(() => claimSlackSend(db, first.id, f.request.requestId, 6)).toThrow('slack-send-already-claimed');
  } finally {
    second.close();
  }
});

it('claims and settles a send while another connection commits, holding the write lock from the start', () => {
  // The Slack e2e send failed now and then as `rejected:slack-send-interrupted`: the worker's claim read the attempt,
  // an import on another connection committed, and SQLite refused the deferred transaction's write at once
  // (SQLITE_BUSY; busy_timeout cannot wait for it).
  tempDir = mkdtempSync(join(tmpdir(), 'brief-slack-send-lock-'));
  db.close();
  db = open(join(tempDir, 'profile.db'));
  const f = fixture();
  const attempt = acceptSlackSend(db, f.request, 3);
  const other = new Database(join(tempDir, 'profile.db'));
  other.pragma('busy_timeout = 0');
  other.exec('CREATE TABLE lock_probe(n INTEGER)');
  const prepare = db.prepare.bind(db);
  let interleaved = 0;
  (db as unknown as { prepare: typeof prepare }).prepare = ((sql: string) => {
    const statement = prepare(sql);
    if (sql !== 'SELECT * FROM slack_send_attempts WHERE id=?') return statement;
    const get = statement.get.bind(statement);
    return Object.assign(Object.create(statement), {
      get: (...args: unknown[]) => {
        const row = get(...args);
        try {
          other.prepare('INSERT INTO lock_probe(n) VALUES(1)').run();
          interleaved++;
        } catch (error) {
          // Waits for the lock: the fixed behaviour.
          expect((error as { code?: string }).code).toBe('SQLITE_BUSY');
        }
        return row;
      },
    });
  }) as typeof prepare;
  try {
    expect(claimSlackSend(db, attempt.id, f.request.requestId, 4).payload).toBe('Hello');
    const receipt = {
      teamId: 'T0FIXTURE',
      selfId: 'U0ME',
      conversationId: 'D1',
      threadTs: null,
      ts: '123.000001',
      clientMessageId: attempt.clientMessageId,
    };
    expect(settleSlackSend(db, attempt.id, { state: 'acknowledged', receipt }, 5).state).toBe('acknowledged');
  } finally {
    delete (db as unknown as { prepare?: unknown }).prepare;
    other.close();
  }
  expect(interleaved).toBe(0);
});

it('keeps a definite retry on its original client identity and allows only one risk-acknowledged successor', () => {
  const f = fixture();
  const first = acceptSlackSend(db, f.request, 3);
  claimSlackSend(db, first.id, f.request.requestId, 4);
  settleSlackSend(db, first.id, { state: 'rejected', code: 'slack-rate-paused' }, 5);
  const retryRequestId = randomUUID();
  const retry = authorizeSlackRetry(db, first.id, retryRequestId, 6);
  expect(retry.id).toBe(first.id);
  expect(retry.clientMessageId).toBe(first.clientMessageId);
  expect(authorizeSlackRetry(db, first.id, retryRequestId, 7).id).toBe(first.id);
  claimSlackSend(db, first.id, retryRequestId, 8);
  settleSlackSend(db, first.id, { state: 'uncertain', code: 'slack-send-response-lost' }, 9);

  const resend = {
    action: 'resend' as const,
    attemptId: first.id,
    draftId: f.draft.id,
    revision: f.draft.revision,
    requestId: randomUUID(),
    acknowledgeDuplicateRisk: true as const,
  };
  const successor = acceptSlackSend(db, resend, 10);
  expect(successor.id).not.toBe(first.id);
  expect(successor.clientMessageId).not.toBe(first.clientMessageId);
  expect(acceptSlackSend(db, { ...resend, requestId: randomUUID() }, 11).id).toBe(successor.id);
  const repeatId = randomUUID();
  expect(acceptSlackSend(db, { ...f.request, requestId: repeatId }, 12).id).toBe(first.id);
  expect(() => claimSlackSend(db, first.id, repeatId, 13)).toThrow('slack-send-already-claimed');
  const edited = saveChatDraft(
    db,
    { id: f.draft.id, target: f.target, body: 'Newer text', revision: f.draft.revision },
    14,
  );
  expect(() => acceptSlackSend(db, { ...f.request, revision: edited.revision, requestId: randomUUID() }, 15)).toThrow(
    'slack-send-unresolved',
  );
  expect(getSlackSendAttempt(db, first.id)?.state).toBe('uncertain');
});

it('preserves discarded-origin evidence for Keep and removes only the deleted account’s attempts', async () => {
  const first = fixture();
  const retained = acceptSlackSend(db, first.request, 3);
  discardChatDraft(db, first.draft.id, first.draft.revision);
  beginSourceDisconnect(db, 'slack', 'keep', first.account.id);
  expect(getSlackSendAttempt(db, retained.id)?.body).toBe('Hello');

  const other = activateSlack(db, {
    teamId: 'T1OTHER',
    userId: 'U1ME',
    teamName: 'Other',
    teamUrl: 'https://other.slack.com',
    enterpriseId: null,
    windowDays: 90,
    now: 4,
  });
  seedRecord(db, 'slack', 'other-target', { accountId: other.id });
  db.prepare(
    "INSERT INTO slack_conversations(account_id,conversation_id,kind,name,updated_at) VALUES(?,'D2','im','Mia',4)",
  ).run(other.id);
  const otherDraft = saveChatDraft(
    db,
    {
      target: {
        source: 'slack',
        accountId: other.id,
        nativeConversationId: 'D2',
        parentId: null,
        recipients: [],
      },
      body: 'Other account',
      revision: 0,
    },
    5,
  );
  const unrelated = acceptSlackSend(
    db,
    { action: 'send', draftId: otherDraft.id, revision: otherDraft.revision, requestId: randomUUID() },
    6,
  );
  beginSourceDisconnect(db, 'slack', 'delete', first.account.id);
  await removeChatAccountState(db, first.account.id);
  expect(getSlackSendAttempt(db, retained.id)).toBeNull();
  expect(getSlackSendAttempt(db, unrelated.id)?.body).toBe('Other account');
});

it('archived target refuses before dispatch', () => {
  const f = fixture(),
    attempt = acceptSlackSend(db, f.request, 3);
  const authorizations = () =>
    db
      .prepare('SELECT state,dispatched_at FROM slack_send_authorizations WHERE attempt_id=? ORDER BY ordinal')
      .all(attempt.id);
  const mark = (condition: string) =>
    db
      .prepare(`UPDATE slack_conversations SET ${condition} WHERE account_id=? AND conversation_id='D1'`)
      .run(f.account.id);
  const conditions = [
    'is_archived=1,unavailable_at=NULL,is_member=1',
    'is_archived=0,unavailable_at=7,is_member=1',
    'is_archived=0,unavailable_at=NULL,is_member=0',
  ];
  // Archived, known unavailable or left after acceptance: the dispatch claim is refused locally, nothing is marked
  // dispatched, and the accepted attempt waits unchanged.
  for (const condition of conditions) {
    mark(condition);
    expect(() => claimSlackSend(db, attempt.id, f.request.requestId, 4)).toThrow('slack-send-target-unavailable');
  }
  expect(getSlackSendAttempt(db, attempt.id)?.state).toBe('prepared');
  expect(authorizations()).toEqual([{ state: 'prepared', dispatched_at: null }]);

  // Cancelled before dispatch, its explicit Retry and a newer revision's Send are refused the same way.
  expect(cancelSlackSend(db, attempt.id, 5).state).toBe('rejected');
  const edited = saveChatDraft(
    db,
    { id: f.draft.id, target: f.target, body: 'Edited for the archived target', revision: f.draft.revision },
    6,
  );
  for (const condition of conditions) {
    mark(condition);
    expect(() => authorizeSlackRetry(db, attempt.id, randomUUID(), 7)).toThrow('slack-send-target-unavailable');
    expect(() =>
      acceptSlackSend(
        db,
        { action: 'send', draftId: edited.id, revision: edited.revision, requestId: randomUUID() },
        8,
      ),
    ).toThrow('slack-send-target-unavailable');
  }
  expect(getChatDraft(db, f.draft.id)?.body).toBe('Edited for the archived target');
  expect(db.prepare('SELECT count(*) n FROM slack_send_attempts').get()).toEqual({ n: 1 });
  expect(authorizations()).toEqual([{ state: 'rejected', dispatched_at: null }]);
});
