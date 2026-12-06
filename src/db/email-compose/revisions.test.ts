import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { activateAccount } from '../source/sourceRepositoryHelpers';
import { setSourceEnabled } from '../source/sourceAccounts';
import { createEmailDraft, readEmailDraft, saveEmailDraft } from './drafts';
import { recordProviderRevision, readEmailRevisions } from './revisions';
import { authorizeEmailAttempt, consumeEmailAuthorization, recordEmailOutcome } from './attempts';
import { emailComposeReads } from './emailComposeReads';
import type { ProviderDraftSnapshot } from '../../shared/node/emailComposeProvider';
import { beginEmailOperation, finishEmailOperation, heldEmailOperation } from './operations';

let db: Db;
const now = 100_000;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => {
  db.close();
});
function setup() {
  const active = activateAccount(db, 'gmail', 'me@example.test', null, 'unavailable');
  const draft = createEmailDraft(db, {
    provider: 'gmail',
    accountId: active.account.id,
    generation: active.connection.generation,
    kind: 'new',
    fields: { to: 'ana@example.test', cc: '', bcc: '', subject: 'Test', markdown: 'Hello' },
    now,
  });
  const snapshot: ProviderDraftSnapshot = {
    binding: {
      provider: 'gmail',
      accountId: draft.accountId,
      generation: draft.generation,
      draftId: 'native',
      messageId: 'message',
    },
    revision: { provider: 'gmail', token: 'message', semanticFingerprint: 'a'.repeat(64) },
    message: {
      from: 'me@example.test',
      to: ['ana@example.test'],
      cc: [],
      bcc: [],
      subject: 'Test',
      html: '<p>Hello</p>',
      text: 'Hello',
      semanticFingerprint: 'a'.repeat(64),
      thread: null,
      files: [],
    },
  };
  return { draft, snapshot, input: { draftId: draft.id, localRevision: 1, operationId: 'save', snapshot, now } };
}
it('refuses cross-account snapshots and candidates even when revision provider matches', () => {
  const { draft, input, snapshot } = setup();
  const wrong = { ...snapshot, binding: { ...snapshot.binding, accountId: 'other-account' } };
  expect(() => recordProviderRevision(db, { ...input, snapshot: wrong, stage: 'committed' })).toThrow(
    'account-mismatch',
  );
  expect(readEmailDraft(db, draft.id)?.providerSavedRevision).toBeNull();
  const operation = beginEmailOperation(db, draft.id, 1, 'save', now);
  expect(() => finishEmailOperation(db, operation.id, 'unknown', now, undefined, wrong.binding)).toThrow(
    'account-mismatch',
  );
  expect(heldEmailOperation(db, draft.id)?.candidate).toBeNull();
});
it('journals a candidate without marking the private draft provider-saved until commit', () => {
  const { draft, input } = setup();
  recordProviderRevision(db, { ...input, stage: 'candidate-created' });
  expect(readEmailDraft(db, draft.id)?.providerSavedRevision).toBeNull();
  const candidate = readEmailRevisions(db, draft.id)[0]!;
  recordProviderRevision(db, { ...input, stage: 'candidate-verified' });
  expect(readEmailRevisions(db, draft.id)[0]?.id).toBe(candidate.id);
  expect(() => recordProviderRevision(db, { ...input, stage: 'prepared' })).toThrow('email-compose-invalid-stage');
  recordProviderRevision(db, { ...input, stage: 'committed' });
  expect(readEmailDraft(db, draft.id)?.providerRevisionId).toBe(candidate.id);
});
it('refuses a stale-generation provider callback and changed committed snapshot', () => {
  const { draft, input, snapshot } = setup();
  recordProviderRevision(db, { ...input, stage: 'committed' });
  expect(() =>
    recordProviderRevision(db, {
      ...input,
      stage: 'committed',
      snapshot: { ...snapshot, message: { ...snapshot.message, text: 'changed' } },
    }),
  ).toThrow('email-compose-immutable-revision');
  setSourceEnabled(db, draft.accountId, false);
  expect(() => recordProviderRevision(db, { ...input, stage: 'committed' })).toThrow('email-compose-account-changed');
});
it('keeps the newer provider binding when an older operation acknowledges late', () => {
  const { draft, input, snapshot } = setup();
  saveEmailDraft(db, draft.id, 1, { ...draft.fields, markdown: 'Updated' }, now + 1);
  recordProviderRevision(db, {
    ...input,
    operationId: 'new',
    localRevision: 2,
    stage: 'committed',
    snapshot: { ...snapshot, revision: { ...snapshot.revision, token: 'new' } },
  });
  const current = readEmailDraft(db, draft.id)?.providerRevisionId;
  recordProviderRevision(db, { ...input, stage: 'committed' });
  expect(readEmailDraft(db, draft.id)).toMatchObject({
    revision: 2,
    providerSavedRevision: 2,
    providerRevisionId: current,
  });
});
it('does not expose dispatch authorization or snapshots through the reader catalog', () => {
  const { draft, input } = setup();
  recordProviderRevision(db, { ...input, stage: 'committed' });
  const attempt = authorizeEmailAttempt(db, draft.id, 1, now);
  const result = emailComposeReads.emailComposeAttempt(db, attempt.id);
  expect(result).toMatchObject({ id: attempt.id, state: 'prepared' });
  expect(result).not.toHaveProperty('authorizationId');
  expect(result).not.toHaveProperty('snapshot');
  expect(consumeEmailAuthorization(db, attempt.id, attempt.authorizationId, now + 4_999)).toBe(false);
  expect(consumeEmailAuthorization(db, attempt.id, attempt.authorizationId, now + 5_000)).toBe(true);
  recordEmailOutcome(db, attempt.id, { kind: 'unknown' }, now + 6_000);
  expect(() => authorizeEmailAttempt(db, draft.id, 1, now + 7_000)).toThrow('email-compose-attempt-held');
});
it('rejects candidate snapshot replacement within an existing operation', () => {
  const { input, snapshot } = setup();
  recordProviderRevision(db, { ...input, stage: 'candidate-created' });
  expect(() =>
    recordProviderRevision(db, {
      ...input,
      stage: 'candidate-verified',
      snapshot: {
        ...snapshot,
        binding: { ...snapshot.binding, messageId: 'different-candidate' },
      },
    }),
  ).toThrow('email-compose-candidate-changed');
});
