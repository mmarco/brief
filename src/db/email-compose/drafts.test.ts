import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../index';
import { activateAccount } from '../source/sourceRepositoryHelpers';
import { setSourceEnabled } from '../source/sourceAccounts';
import { finishRetentionOperation, insertRetentionOperation } from '../source/sourceRetentionOperations';
import {
  createEmailDraft,
  listEmailDrafts,
  readEmailDraft,
  saveEmailDraft,
  saveEmailDraftAfterKeepFence,
} from './drafts';
import { recordProviderRevision, readEmailRevisions } from './revisions';
import { authorizeEmailAttempt, consumeEmailAuthorization, getEmailAttempt, recordEmailOutcome } from './attempts';
import type { ProviderDraftSnapshot } from '../../shared/node/emailComposeProvider';

const now = Date.UTC(2026, 9, 18, 12);
const fields = { to: 'ana@example.test', cc: '', bcc: '', subject: 'Subject', markdown: '**Hello**' };
let db: Db;
let directory: string;
let accountId: string;
let generation: number;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'brief-email-compose-test-'));
  db = open(join(directory, 'brief.db'));
  const active = activateAccount(db, 'gmail', 'me@example.test', null, 'test-account-unavailable');
  accountId = active.account.id;
  generation = active.connection.generation;
});
afterEach(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

function create() {
  return createEmailDraft(db, { provider: 'gmail', accountId, generation, kind: 'new', fields, now });
}
function acknowledge(draftId: string, localRevision = 1): void {
  const snapshot: ProviderDraftSnapshot = {
    binding: { provider: 'gmail', accountId, generation, draftId: 'provider-draft', messageId: 'provider-message' },
    revision: { provider: 'gmail', token: 'provider-message', semanticFingerprint: 'a'.repeat(64) },
    message: {
      from: 'me@example.test',
      to: ['ana@example.test'],
      cc: [],
      bcc: [],
      subject: 'Subject',
      html: '<p>Hello</p>',
      text: 'Hello',
      semanticFingerprint: 'a'.repeat(64),
      files: [],
      thread: null,
    },
  };
  recordProviderRevision(db, {
    draftId,
    operationId: `save-${localRevision}`,
    localRevision,
    snapshot,
    stage: 'committed',
    now,
  });
}

describe('private durable mail preparation', () => {
  it('uses revision CAS and recovers the winning Markdown after reopening', () => {
    const draft = create();
    expect(saveEmailDraft(db, draft.id, 1, { ...fields, markdown: 'New version' }, now + 1).kind).toBe('saved');
    expect(saveEmailDraft(db, draft.id, 1, { ...fields, markdown: 'Stale version' }, now + 2).kind).toBe('stale');
    db.close();
    db = open(join(directory, 'brief.db'));
    expect(readEmailDraft(db, draft.id)).toMatchObject({ revision: 2, fields: { markdown: 'New version' } });
  });

  it('keeps same-subject drafts distinct and private', () => {
    const a = create(),
      b = create();
    expect(a.id).not.toBe(b.id);
    expect(listEmailDrafts(db, { accountId }, undefined, 1).items).toHaveLength(1);
    const first = listEmailDrafts(db, { accountId }, undefined, 1);
    expect(first.nextCursor).not.toBeNull();
    const second = listEmailDrafts(db, { accountId }, first.nextCursor!, 1);
    expect(second.items[0]!.id).not.toBe(first.items[0]!.id);
    expect(db.prepare('SELECT count(*) AS n FROM source_records').get()).toEqual({ n: 0 });
  });

  it('does not let a late provider acknowledgement clear a newer private revision', () => {
    const draft = create();
    saveEmailDraft(db, draft.id, 1, { ...fields, markdown: 'Newer private text' }, now + 1);
    acknowledge(draft.id);
    expect(readEmailDraft(db, draft.id)).toMatchObject({
      revision: 2,
      providerSavedRevision: 1,
      fields: { markdown: 'Newer private text' },
    });
    expect(readEmailRevisions(db, draft.id)).toHaveLength(1);
  });

  it('fences stale account generations and refuses cross-scope cursors', () => {
    const draft = create();
    create();
    const cursor = listEmailDrafts(db, { accountId }, undefined, 1).nextCursor!;
    expect(() => listEmailDrafts(db, { accountId: 'another-account' }, cursor, 1)).toThrow();
    setSourceEnabled(db, accountId, false);
    expect(() => saveEmailDraft(db, draft.id, 1, fields, now + 1)).toThrow('email-compose-account-changed');
  });
  it('keeps only exact old-generation private text after a journaled Keep fence', () => {
    const draft = create();
    acknowledge(draft.id);
    insertRetentionOperation(db, {
      operationId: 'keep-mail',
      source: 'gmail',
      mode: 'keep',
      accountIds: [accountId],
      allAccounts: false,
      stage: 'release',
      errorCode: null,
    });
    setSourceEnabled(db, accountId, false);
    expect(
      saveEmailDraftAfterKeepFence(db, draft, 1, { ...fields, markdown: 'Held private text' }, now + 1, 2).kind,
    ).toBe('saved');
    expect(readEmailDraft(db, draft.id)).toMatchObject({
      revision: 2,
      providerSavedRevision: 1,
      fields: { markdown: 'Held private text' },
    });
    expect(readEmailRevisions(db, draft.id)).toHaveLength(1);
    expect(saveEmailDraftAfterKeepFence(db, draft, 1, fields, now + 2, 2).kind).toBe('stale');
    db.prepare("UPDATE source_retention_operations SET stage='complete' WHERE operation_id='keep-mail'").run();
    expect(finishRetentionOperation(db, 'keep-mail')).toBe(true);
    setSourceEnabled(db, accountId, true);
    expect(() => saveEmailDraftAfterKeepFence(db, draft, 2, fields, now + 3, 3)).toThrow(
      'email-compose-account-changed',
    );
  });
  it('rejects private retention writes without an exact Keep operation', () => {
    const draft = create();
    setSourceEnabled(db, accountId, false);
    expect(() => saveEmailDraftAfterKeepFence(db, draft, 1, fields, now + 1)).toThrow('email-compose-account-changed');
    insertRetentionOperation(db, {
      operationId: 'delete-mail',
      source: 'gmail',
      mode: 'delete',
      accountIds: [accountId],
      allAccounts: false,
      stage: 'release',
      errorCode: null,
    });
    expect(() => saveEmailDraftAfterKeepFence(db, draft, 1, fields, now + 1)).toThrow('email-compose-account-changed');
  });

  it('cascades account-owned preparation and revision history only on Delete', () => {
    const draft = create();
    acknowledge(draft.id);
    db.prepare('DELETE FROM source_accounts WHERE id=?').run(accountId);
    expect(readEmailDraft(db, draft.id)).toBeNull();
    expect(readEmailRevisions(db, draft.id)).toEqual([]);
  });
});

describe('immutable email dispatch authorization', () => {
  it('requires a provider-confirmed revision and consumes its authorization only once', () => {
    const draft = create();
    expect(() => authorizeEmailAttempt(db, draft.id, 1, now)).toThrow('email-compose-not-provider-saved');
    acknowledge(draft.id);
    const attempt = authorizeEmailAttempt(db, draft.id, 1, now);
    expect(consumeEmailAuthorization(db, attempt.id, 'wrong', now + 5_000)).toBe(false);
    expect(consumeEmailAuthorization(db, attempt.id, attempt.authorizationId, now + 5_000)).toBe(true);
    expect(consumeEmailAuthorization(db, attempt.id, attempt.authorizationId, now + 5_001)).toBe(false);
    expect(getEmailAttempt(db, attempt.id)).toMatchObject({ state: 'dispatching', localRevision: 1 });
  });

  it('preserves immutable content and blocks dispatch after a local edit', () => {
    const draft = create();
    acknowledge(draft.id);
    const attempt = authorizeEmailAttempt(db, draft.id, 1, now);
    saveEmailDraft(db, draft.id, 1, { ...fields, to: 'other@example.test', markdown: 'Changed' }, now + 1);
    expect(consumeEmailAuthorization(db, attempt.id, attempt.authorizationId, now + 5_000)).toBe(false);
    expect(getEmailAttempt(db, attempt.id)?.snapshot.message).toMatchObject({
      to: ['ana@example.test'],
      text: 'Hello',
    });
  });

  it('distinguishes accepted from confirmed and never downgrades terminal evidence', () => {
    const draft = create();
    acknowledge(draft.id);
    const attempt = authorizeEmailAttempt(db, draft.id, 1, now);
    consumeEmailAuthorization(db, attempt.id, attempt.authorizationId, now + 5_000);
    recordEmailOutcome(db, attempt.id, { kind: 'accepted', evidence: null }, now + 6_000);
    expect(getEmailAttempt(db, attempt.id)?.state).toBe('accepted');
    recordEmailOutcome(
      db,
      attempt.id,
      { kind: 'sent-confirmed', evidence: { nativeMessageId: 'sent-1', observedAt: now + 7_000 } },
      now + 7_000,
    );
    recordEmailOutcome(db, attempt.id, { kind: 'unknown' }, now + 8_000);
    expect(getEmailAttempt(db, attempt.id)?.state).toBe('sent-confirmed');
    expect(db.prepare('SELECT count(*) AS n FROM source_records').get()).toEqual({ n: 0 });
  });
});
