import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { activateAccount } from '../source/sourceRepositoryHelpers';
import { createEmailDraft } from './drafts';
import { recordProviderRevision } from './revisions';
import { authorizeEmailAttempt, consumeEmailAuthorization, recordEmailOutcome } from './attempts';
import type { ProviderDraftSnapshot } from '../../shared/node/emailComposeProvider';
import { acquiredAppleSentEvidence } from './appleSentEvidence';

let db: Db;
beforeEach(() => (db = open(':memory:')));
afterEach(() => db.close());

it('requires one live acquired Sent row, exact account/RFC receipt and verified matching MIME content', () => {
  const active = activateAccount(db, 'apple-mail', 'native-owner', null, 'test-account-unavailable');
  const accountId = active.account.id;
  const generation = active.connection.generation;
  const draft = createEmailDraft(db, {
    accountId,
    provider: 'apple-mail',
    generation,
    kind: 'new',
    fields: { to: 'ana@example.test', cc: '', bcc: '', subject: 'Same subject', markdown: 'Hello' },
    now: 100,
  });
  const message: ProviderDraftSnapshot['message'] = {
    from: 'me@example.test',
    to: ['ana@example.test'],
    cc: [],
    bcc: [],
    subject: 'Same subject',
    html: '<p>Hello</p>',
    text: 'Hello',
    semanticFingerprint: 'a'.repeat(64),
    files: [],
    thread: null,
  };
  const snapshot: ProviderDraftSnapshot = {
    binding: {
      provider: 'apple-mail',
      accountId,
      generation,
      storeEpoch: 'epoch',
      nativeAccountId: 'native-owner',
      mailboxId: 'imap://native-owner/Drafts',
      messageId: '12',
    },
    revision: { provider: 'apple-mail', token: 'b'.repeat(64), semanticFingerprint: message.semanticFingerprint },
    message,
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
    { kind: 'accepted', evidence: { nativeMessageId: '<owned@example.test>', observedAt: 5_103 } },
    5_103,
  );
  const proof = { recordId: '', sourceSha256: 'c'.repeat(64), message };
  expect(acquiredAppleSentEvidence(db, draft, attempt.id, 5_104, null)).toBeNull();
  const wrongBox = seedRecord(db, 'apple-mail', 'wrong-box', {
    accountId,
    edit: (p) => {
      if (p.source === 'apple-mail') {
        p.rfcMessageId = 'owned@example.test';
        p.mailboxKey = 'imap://native-owner/INBOX';
      }
    },
  });
  expect(acquiredAppleSentEvidence(db, draft, attempt.id, 5_104, { ...proof, recordId: wrongBox.id })).toBeNull();
  const other = activateAccount(db, 'apple-mail', 'other-native-owner', null, 'test-account-unavailable');
  const otherSent = seedRecord(db, 'apple-mail', 'other-sent', {
    accountId: other.account.id,
    edit: (p) => {
      if (p.source === 'apple-mail') {
        p.rfcMessageId = '<owned@example.test>';
        p.mailboxKey = 'imap://other-native-owner/Sent%20Messages';
      }
    },
  });
  expect(acquiredAppleSentEvidence(db, draft, attempt.id, 5_104, { ...proof, recordId: otherSent.id })).toBeNull();
  const sent = seedRecord(db, 'apple-mail', 'sent', {
    accountId,
    edit: (p) => {
      if (p.source === 'apple-mail') {
        p.rfcMessageId = 'owned@example.test';
        p.mailboxKey = 'imap://native-owner/Sent%20Messages';
      }
    },
  });
  expect(
    acquiredAppleSentEvidence(db, draft, attempt.id, 5_104, {
      ...proof,
      recordId: sent.id,
      message: { ...message, text: 'Different body' },
    }),
  ).toBeNull();
  expect(acquiredAppleSentEvidence(db, draft, attempt.id, 5_104, { ...proof, recordId: sent.id })).toEqual({
    nativeMessageId: '<owned@example.test>',
    observedAt: 5_104,
  });
  const duplicate = seedRecord(db, 'apple-mail', 'duplicate', {
    accountId,
    edit: (p) => {
      if (p.source === 'apple-mail') {
        p.rfcMessageId = '<owned@example.test>';
        p.mailboxKey = 'imap://native-owner/Sent%20Messages';
      }
    },
  });
  expect(acquiredAppleSentEvidence(db, draft, attempt.id, 5_105, { ...proof, recordId: sent.id })).toBeNull();
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(duplicate.id);
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(sent.id);
  expect(acquiredAppleSentEvidence(db, draft, attempt.id, 5_106, { ...proof, recordId: sent.id })).toBeNull();
});
