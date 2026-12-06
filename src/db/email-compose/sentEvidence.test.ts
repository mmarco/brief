import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { activateAccount } from '../source/sourceRepositoryHelpers';
import { createEmailDraft } from './drafts';
import { recordProviderRevision } from './revisions';
import { authorizeEmailAttempt, consumeEmailAuthorization, recordEmailOutcome } from './attempts';
import type { ProviderDraftSnapshot } from '../../shared/node/emailComposeProvider';
import {
  acceptedGmailAttemptIdsForAccount,
  acceptedGmailSentMessageId,
  acquiredGmailSentEvidence,
} from './sentEvidence';

let db: Db;
beforeEach(() => (db = open(':memory:')));
afterEach(() => db.close());

it('uses the exact account/message lookup only for acquired Sent rows', () => {
  const sentPlan = db
    .prepare(
      'EXPLAIN QUERY PLAN SELECT record_id FROM gmail_messages WHERE account_id=? AND message_id=? AND provider_sent=1 AND provider_draft=0',
    )
    .all('account', 'message') as { detail: string }[];
  expect(sentPlan.map((row) => row.detail).join(' | ')).toMatch(/INDEX gmail_messages_account_message/);
  expect(() =>
    db.prepare('SELECT record_id FROM gmail_messages INDEXED BY gmail_messages_account_message WHERE account_id=?'),
  ).toThrow(/no query solution/);
});

it('confirms only an exact acquired Sent row for the accepted receipt in the same account', () => {
  const active = activateAccount(db, 'gmail', 'gmail', null, 'unavailable');
  const wrong = seedRecord(db, 'gmail', 'wrong-native-id', {
    accountId: active.account.id,
    edit: (payload) => {
      if (payload.source === 'gmail') payload.labels = ['SENT'];
    },
  });
  const generation = (
    db.prepare('SELECT generation FROM source_connections WHERE account_id=?').get(wrong.account_id) as {
      generation: number;
    }
  ).generation;
  const draft = createEmailDraft(db, {
    accountId: wrong.account_id,
    provider: 'gmail',
    generation,
    kind: 'new',
    fields: { to: 'ana@example.test', cc: '', bcc: '', subject: 'same subject', markdown: 'Hello' },
    now: 100,
  });
  const snapshot: ProviderDraftSnapshot = {
    binding: {
      provider: 'gmail',
      accountId: draft.accountId,
      generation,
      draftId: 'native-draft',
      messageId: 'draft-revision',
    },
    revision: { provider: 'gmail', token: 'draft-revision', semanticFingerprint: 'a'.repeat(64) },
    message: {
      from: 'me@example.test',
      to: ['ana@example.test'],
      cc: [],
      bcc: [],
      subject: 'same subject',
      html: '<p>Hello</p>',
      text: 'Hello',
      semanticFingerprint: 'a'.repeat(64),
      files: [],
      thread: null,
    },
  };
  recordProviderRevision(db, {
    draftId: draft.id,
    localRevision: 1,
    operationId: 'save',
    snapshot,
    stage: 'committed',
    now: 101,
  });
  const attempt = authorizeEmailAttempt(db, draft.id, 1, 102);
  expect(consumeEmailAuthorization(db, attempt.id, attempt.authorizationId, 5_102)).toBe(true);
  recordEmailOutcome(
    db,
    attempt.id,
    { kind: 'accepted', evidence: { nativeMessageId: 'sent-exact', observedAt: 5_103 } },
    5_103,
  );
  expect(acceptedGmailAttemptIdsForAccount(db, draft.accountId, 4)).toEqual([]);
  expect(acceptedGmailAttemptIdsForAccount(db, 'another-account', 4)).toEqual([]);
  expect(acceptedGmailAttemptIdsForAccount(db, draft.accountId, 0)).toEqual([]);
  expect(acquiredGmailSentEvidence(db, draft, attempt.id, 5_104)).toBeNull();

  const other = activateAccount(db, 'gmail', 'other@gmail.test', null, 'unavailable');
  const otherSent = seedRecord(db, 'gmail', 'other-sent', {
    accountId: other.account.id,
    edit: (payload) => {
      if (payload.source === 'gmail') payload.labels = ['SENT'];
    },
  });
  db.prepare('UPDATE gmail_messages SET message_id=? WHERE record_id=?').run('sent-exact', otherSent.id);
  expect(acquiredGmailSentEvidence(db, draft, attempt.id, 5_104)).toBeNull();

  const exact = seedRecord(db, 'gmail', 'sent-exact', {
    accountId: active.account.id,
    edit: (payload) => {
      if (payload.source === 'gmail') payload.labels = ['SENT'];
    },
  });
  expect(exact.account_id).toBe(draft.accountId);
  expect(acquiredGmailSentEvidence(db, draft, attempt.id, 5_105)).toEqual({
    nativeMessageId: 'sent-exact',
    observedAt: 5_105,
  });
  expect(acceptedGmailAttemptIdsForAccount(db, draft.accountId, 4)).toEqual([attempt.id]);
  const duplicate = seedRecord(db, 'gmail', 'duplicate-sent', {
    accountId: draft.accountId,
    edit: (payload) => {
      if (payload.source === 'gmail') payload.labels = ['SENT'];
    },
  });
  db.prepare('UPDATE gmail_messages SET message_id=? WHERE record_id=?').run('sent-exact', duplicate.id);
  expect(acquiredGmailSentEvidence(db, draft, attempt.id, 5_105)).toBeNull();
  expect(acceptedGmailAttemptIdsForAccount(db, draft.accountId, 4)).toEqual([]);
  db.prepare('UPDATE gmail_messages SET provider_sent=0 WHERE record_id=?').run(duplicate.id);
  db.prepare('UPDATE gmail_messages SET provider_sent=0 WHERE record_id=?').run(exact.id);
  expect(acquiredGmailSentEvidence(db, draft, attempt.id, 5_106)).toBeNull();
  db.prepare('UPDATE gmail_messages SET provider_sent=1 WHERE record_id=?').run(exact.id);
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(exact.id);
  expect(acquiredGmailSentEvidence(db, draft, attempt.id, 5_107)).toBeNull();
});

it('finds a later exact Sent receipt beyond four older accepted attempts without evidence', () => {
  const active = activateAccount(db, 'gmail', 'me@example.test', null, 'unavailable');
  let provenAttemptId = '';
  for (let n = 0; n < 5; n++) {
    const draft = createEmailDraft(db, {
      accountId: active.account.id,
      provider: 'gmail',
      generation: active.connection.generation,
      kind: 'new',
      fields: { to: '', cc: '', bcc: '', subject: `Draft ${n}`, markdown: 'Body' },
      now: n + 1,
    });
    const snapshot: ProviderDraftSnapshot = {
      binding: {
        provider: 'gmail',
        accountId: draft.accountId,
        generation: draft.generation,
        draftId: `native-draft-${n}`,
        messageId: `draft-message-${n}`,
      },
      revision: { provider: 'gmail', token: `draft-message-${n}`, semanticFingerprint: 'a'.repeat(64) },
      message: {
        from: 'me@example.test',
        to: [],
        cc: [],
        bcc: [],
        subject: `Draft ${n}`,
        html: '<p>Body</p>',
        text: 'Body',
        semanticFingerprint: 'a'.repeat(64),
        files: [],
        thread: null,
      },
    };
    recordProviderRevision(db, {
      draftId: draft.id,
      localRevision: 1,
      operationId: `save-${n}`,
      snapshot,
      stage: 'committed',
      now: n + 10,
    });
    const attempt = authorizeEmailAttempt(db, draft.id, 1, n + 20);
    expect(consumeEmailAuthorization(db, attempt.id, attempt.authorizationId, n + 5_020)).toBe(true);
    recordEmailOutcome(
      db,
      attempt.id,
      { kind: 'accepted', evidence: { nativeMessageId: `sent-${n}`, observedAt: n + 5_030 } },
      n + 5_030,
    );
    if (n === 4) provenAttemptId = attempt.id;
  }
  const sent = seedRecord(db, 'gmail', 'sent-4', {
    accountId: active.account.id,
    edit: (payload) => {
      if (payload.source === 'gmail') payload.labels = ['SENT'];
    },
  });
  expect(sent.account_id).toBe(active.account.id);
  expect(acceptedGmailAttemptIdsForAccount(db, active.account.id, 4)).toEqual([provenAttemptId]);
});

// BUG-016 (complete-uat-ws08-compose-sending D11): a lost Gmail send has no receipt id. Gmail's drafts.send creates a
// new message with a new API id, so the bound identity is the dispatched draft's RFC Message-ID (`rfcMessageId`).
const BOUND = '<lost-send@mail.example.test>';
function lostGmailSend(options: { rfcMessageId?: string; outcome?: 'unknown' | 'dispatching' } = {}) {
  const active = activateAccount(db, 'gmail', 'me@example.test', null, 'unavailable');
  const draft = createEmailDraft(db, {
    accountId: active.account.id,
    provider: 'gmail',
    generation: active.connection.generation,
    kind: 'new',
    fields: { to: 'ana@example.test', cc: '', bcc: '', subject: 'Lost reply', markdown: 'Hello' },
    now: 100,
  });
  const snapshot: ProviderDraftSnapshot = {
    binding: {
      provider: 'gmail',
      accountId: draft.accountId,
      generation: draft.generation,
      draftId: 'native-draft',
      messageId: 'draft-message',
      ...('rfcMessageId' in options
        ? options.rfcMessageId
          ? { rfcMessageId: options.rfcMessageId }
          : {}
        : { rfcMessageId: BOUND }),
    },
    revision: { provider: 'gmail', token: 'draft-message', semanticFingerprint: 'a'.repeat(64) },
    message: {
      from: 'me@example.test',
      to: ['ana@example.test'],
      cc: [],
      bcc: [],
      subject: 'Lost reply',
      html: '<p>Hello</p>',
      text: 'Hello',
      semanticFingerprint: 'a'.repeat(64),
      files: [],
      thread: null,
    },
  };
  recordProviderRevision(db, {
    draftId: draft.id,
    localRevision: 1,
    operationId: 'save',
    snapshot,
    stage: 'committed',
    now: 101,
  });
  const attempt = authorizeEmailAttempt(db, draft.id, 1, 102);
  expect(consumeEmailAuthorization(db, attempt.id, attempt.authorizationId, 5_102)).toBe(true);
  if (options.outcome !== 'dispatching') recordEmailOutcome(db, attempt.id, { kind: 'unknown' }, 5_103);
  return { active, draft, attempt };
}
/** An acquired Gmail message in `accountId`: SENT unless `label` says otherwise, at 5_200 ms unless `timestamp`. */
function acquired(
  accountId: string,
  key: string,
  options: { messageIdHeader?: string; subject?: string; threadId?: string; label?: string; timestamp?: number } = {},
) {
  return seedRecord(db, 'gmail', key, {
    accountId,
    edit: (payload) => {
      if (payload.source !== 'gmail') return;
      payload.labels = [options.label ?? 'SENT'];
      payload.timestamp = options.timestamp ?? 5_200;
      payload.headers = payload.headers.filter((h) => h.name.toLowerCase() !== 'message-id');
      if (options.messageIdHeader) payload.headers.push({ name: 'Message-ID', value: options.messageIdHeader });
      if (options.subject !== undefined) {
        payload.title = options.subject;
        payload.headers = payload.headers.filter((h) => h.name.toLowerCase() !== 'subject');
        payload.headers.push({ name: 'Subject', value: options.subject });
      }
      if (options.threadId !== undefined) payload.threadId = options.threadId;
    },
  });
}

it('an unknown Gmail attempt is confirmed by exactly one acquired Sent message with its bound identity', () => {
  const { active, draft, attempt } = lostGmailSend();
  expect(acquiredGmailSentEvidence(db, draft, attempt.id, 6_000)).toBeNull();

  // The same identity in another account, as a Gmail draft, or deleted, is not this attempt's Sent message.
  const other = activateAccount(db, 'gmail', 'other@example.test', null, 'unavailable');
  acquired(other.account.id, 'other-sent', { messageIdHeader: BOUND });
  acquired(active.account.id, 'still-a-draft', { messageIdHeader: BOUND, label: 'DRAFT' });
  const deleted = acquired(active.account.id, 'deleted-sent', { messageIdHeader: BOUND });
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(deleted.id);
  expect(acquiredGmailSentEvidence(db, draft, attempt.id, 6_000)).toBeNull();

  // Gmail gives the sent message a new API id; its RFC Message-ID is the dispatched draft's.
  acquired(active.account.id, 'sent-new-id', { messageIdHeader: BOUND });
  expect(acquiredGmailSentEvidence(db, draft, attempt.id, 6_001)).toEqual({
    nativeMessageId: 'sent-new-id',
    observedAt: 6_001,
  });
  recordEmailOutcome(
    db,
    attempt.id,
    { kind: 'sent-confirmed', evidence: { nativeMessageId: 'sent-new-id', observedAt: 6_001 } },
    6_001,
  );
  expect(db.prepare('SELECT state FROM email_compose_attempts WHERE id=?').get(attempt.id)).toEqual({
    state: 'sent-confirmed',
  });

  // A dispatch still in flight (or interrupted) reads the same identity.
  const inFlight = lostGmailSend({ outcome: 'dispatching', rfcMessageId: '<in-flight@mail.example.test>' });
  expect(acquiredGmailSentEvidence(db, inFlight.draft, inFlight.attempt.id, 6_002)).toBeNull();
  acquired(inFlight.active.account.id, 'in-flight-sent', { messageIdHeader: '<in-flight@mail.example.test>' });
  expect(acquiredGmailSentEvidence(db, inFlight.draft, inFlight.attempt.id, 6_002)).toEqual({
    nativeMessageId: 'in-flight-sent',
    observedAt: 6_002,
  });
});

it('an unknown attempt is not confirmed by a same-subject or same-thread Sent message without that identity', () => {
  const { active, draft, attempt } = lostGmailSend();
  acquired(active.account.id, 'same-subject', { subject: 'Lost reply', messageIdHeader: '<other@mail.example.test>' });
  acquired(active.account.id, 'same-thread', { threadId: 'draft-message', subject: 'Lost reply' });
  acquired(active.account.id, 'draft-api-id', { subject: 'Lost reply' });
  acquired(active.account.id, 'case-differs', { messageIdHeader: BOUND.toUpperCase() });
  acquired(active.account.id, 'before-dispatch', { messageIdHeader: BOUND, timestamp: 5_102 - 2 * 24 * 3_600_000 });
  expect(acquiredGmailSentEvidence(db, draft, attempt.id, 6_000)).toBeNull();

  // A draft whose Message-ID Brief never saw has no identity: nothing confirms it.
  const unbound = lostGmailSend({ rfcMessageId: '' });
  acquired(unbound.active.account.id, 'unbound-same-subject', { subject: 'Lost reply', messageIdHeader: BOUND });
  expect(acquiredGmailSentEvidence(db, unbound.draft, unbound.attempt.id, 6_000)).toBeNull();
});

it('two matching Sent rows confirm nothing', () => {
  const { active, draft, attempt } = lostGmailSend();
  acquired(active.account.id, 'sent-one', { messageIdHeader: BOUND });
  expect(acquiredGmailSentEvidence(db, draft, attempt.id, 6_000)).not.toBeNull();
  acquired(active.account.id, 'sent-two', { messageIdHeader: BOUND });
  expect(acquiredGmailSentEvidence(db, draft, attempt.id, 6_000)).toBeNull();
});

it('a deleting account confirms nothing', () => {
  const { active, draft, attempt } = lostGmailSend();
  acquired(active.account.id, 'sent-new-id', { messageIdHeader: BOUND });
  expect(acquiredGmailSentEvidence(db, draft, attempt.id, 6_000)).not.toBeNull();
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(active.account.id);
  expect(acquiredGmailSentEvidence(db, draft, attempt.id, 6_000)).toBeNull();
  db.prepare("UPDATE source_connections SET phase='idle', generation=generation+1 WHERE account_id=?").run(
    active.account.id,
  );
  expect(acquiredGmailSentEvidence(db, draft, attempt.id, 6_000)).toBeNull();
});

it('a Sent message stamped far after dispatch does not confirm a lost send', () => {
  const { active, draft, attempt } = lostGmailSend();
  // drafts.send stamps its Sent message at send time: one two days after dispatch is outside the bounded window.
  acquired(active.account.id, 'sent-much-later', { messageIdHeader: BOUND, timestamp: 5_102 + 2 * 24 * 3_600_000 });
  expect(acquiredGmailSentEvidence(db, draft, attempt.id, 6_000)).toBeNull();
  // Within the window (Gmail's clock up to a day ahead of the Mac's) it does.
  acquired(active.account.id, 'sent-clock-ahead', { messageIdHeader: BOUND, timestamp: 5_102 + 23 * 3_600_000 });
  expect(acquiredGmailSentEvidence(db, draft, attempt.id, 6_000)).toEqual({
    nativeMessageId: 'sent-clock-ahead',
    observedAt: 6_000,
  });
});

// Value: protects=the Gmail send check reads only the message an accepted send returned, for this draft's account and generation; fails_when=an unknown, dispatching or foreign attempt gets an id to read, or a receipt without an id does; why_new=the direct read needs the receipt id outside acquisition (confirm-gmail-send-by-direct-read); seam=db
it('names the accepted receipt id for the direct read only for an accepted attempt of this draft', () => {
  const { draft, attempt } = lostGmailSend({ outcome: 'dispatching' });
  expect(acceptedGmailSentMessageId(db, draft, attempt.id)).toBeNull();
  recordEmailOutcome(
    db,
    attempt.id,
    { kind: 'accepted', evidence: { nativeMessageId: 'sent-exact', observedAt: 5_103 } },
    5_103,
  );
  expect(acceptedGmailSentMessageId(db, draft, attempt.id)).toBe('sent-exact');
  expect(acceptedGmailSentMessageId(db, { ...draft, accountId: 'another-account' }, attempt.id)).toBeNull();
  expect(acceptedGmailSentMessageId(db, { ...draft, generation: draft.generation + 1 }, attempt.id)).toBeNull();
  expect(acceptedGmailSentMessageId(db, draft, 'missing-attempt')).toBeNull();
});

it('names no id for an unknown attempt or an accepted receipt without one', () => {
  const lost = lostGmailSend();
  expect(acceptedGmailSentMessageId(db, lost.draft, lost.attempt.id)).toBeNull();
  db.prepare('UPDATE email_compose_attempts SET state=?, outcome_json=? WHERE id=?').run(
    'accepted',
    JSON.stringify({ kind: 'accepted', evidence: null }),
    lost.attempt.id,
  );
  expect(acceptedGmailSentMessageId(db, lost.draft, lost.attempt.id)).toBeNull();
});
