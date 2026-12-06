import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { activateAccount } from '../source/sourceRepositoryHelpers';
import { createEmailDraft } from './drafts';
import { recordProviderRevision } from './revisions';
import {
  authorizeEmailAttempt,
  cancelEmailAuthorization,
  consumeEmailAuthorization,
  recordEmailOutcome,
} from './attempts';
import {
  addEmailFile,
  listEmailFiles,
  listReusableEmailFiles,
  selectEmailFiles,
  removeEmailFile,
  releasableEmailFiles,
} from './files';
import type { ProviderDraftSnapshot } from '../../shared/node/emailComposeProvider';

let db: Db;
const now = 100_000;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => {
  db.close();
});
it('keeps observed provider versions out of local selection until explicit adoption', () => {
  const draft = owned();
  const selected = file(draft);
  const observed = addEmailFile(db, {
    draftId: draft.id,
    accountId: draft.accountId,
    generation: draft.generation,
    revision: 1,
    name: 'external.txt',
    mimeType: 'text/plain',
    size: 6,
    sha256: 'b'.repeat(64),
    storageKey: 'observed',
    now,
    origin: 'provider',
    selected: false,
  });
  expect(listEmailFiles(db, draft.id).map((item) => item.id)).toEqual([selected.id]);
  const owner = { accountId: draft.accountId, generation: draft.generation, draftId: draft.id };
  expect(
    listReusableEmailFiles(db, owner, { name: observed.name, size: observed.size, sha256: observed.sha256 }).map(
      (item) => item.id,
    ),
  ).toEqual([observed.id]);
  selectEmailFiles(db, owner, [observed.id]);
  expect(listEmailFiles(db, draft.id).map((item) => item.id)).toEqual([observed.id]);
  expect(db.prepare('SELECT state FROM email_compose_files WHERE id=?').get(selected.id)).toEqual({ state: 'ready' });
  const other = owned('other@example.test');
  expect(() => selectEmailFiles(db, { ...owner, accountId: other.accountId }, [observed.id])).toThrow('file-owner');
});
function owned(key = 'me@example.test') {
  const active = activateAccount(db, 'gmail', key, null, 'unavailable');
  return createEmailDraft(db, {
    provider: 'gmail',
    accountId: active.account.id,
    generation: active.connection.generation,
    kind: 'new',
    fields: { to: 'ana@example.test', cc: '', bcc: '', subject: 'Test', markdown: 'Hello' },
    now,
  });
}
function file(draft: ReturnType<typeof owned>) {
  return addEmailFile(db, {
    draftId: draft.id,
    accountId: draft.accountId,
    generation: draft.generation,
    revision: 1,
    name: 'report.txt',
    mimeType: 'text/plain',
    size: 5,
    sha256: 'a'.repeat(64),
    storageKey: 'owned-file',
    now,
  });
}
function attempt(draft: ReturnType<typeof owned>, attached: ReturnType<typeof file>) {
  const snapshot: ProviderDraftSnapshot = {
    binding: {
      provider: 'gmail',
      accountId: draft.accountId,
      generation: draft.generation,
      draftId: 'native',
      messageId: 'message',
    },
    revision: { provider: 'gmail', token: 'message', semanticFingerprint: 'b'.repeat(64) },
    message: {
      from: 'me@example.test',
      to: ['ana@example.test'],
      cc: [],
      bcc: [],
      subject: 'Test',
      html: '<p>Hello</p>',
      text: 'Hello',
      semanticFingerprint: 'b'.repeat(64),
      thread: null,
      files: [{ ...attached, path: '/private/ephemeral/path' }],
    },
  };
  recordProviderRevision(db, {
    draftId: draft.id,
    localRevision: 1,
    operationId: 'save',
    stage: 'committed',
    snapshot,
    now,
  });
  return authorizeEmailAttempt(db, draft.id, 1, now);
}
it('retains a removed file while an unknown attempt owns its lease', () => {
  const draft = owned(),
    attached = file(draft),
    send = attempt(draft, attached);
  expect(JSON.stringify(send.snapshot)).not.toContain('/private/ephemeral/path');
  expect(consumeEmailAuthorization(db, send.id, send.authorizationId, now + 5_000)).toBe(true);
  recordEmailOutcome(db, send.id, { kind: 'unknown' }, now + 6_000);
  removeEmailFile(db, draft.id, attached.id, draft.accountId, draft.generation);
  expect(listEmailFiles(db, draft.id)).toEqual([]);
  expect(releasableEmailFiles(db, draft.accountId)).toEqual([]);
  recordEmailOutcome(
    db,
    send.id,
    { kind: 'sent-confirmed', evidence: { nativeMessageId: 'sent', observedAt: now + 7_000 } },
    now + 7_000,
  );
  expect(releasableEmailFiles(db, draft.accountId).map((f) => f.id)).toEqual([attached.id]);
});
it('releases a cancelled preparation and keeps another account out', () => {
  const draft = owned(),
    other = owned('other@example.test'),
    attached = file(draft),
    send = attempt(draft, attached);
  expect(() => removeEmailFile(db, draft.id, attached.id, other.accountId, other.generation)).toThrow(
    'email-compose-file-owner',
  );
  expect(releasableEmailFiles(db, other.accountId)).toEqual([]);
  cancelEmailAuthorization(db, send.id, now + 1);
  removeEmailFile(db, draft.id, attached.id, draft.accountId, draft.generation);
  expect(releasableEmailFiles(db, draft.accountId)).toHaveLength(1);
});
it('account deletion cascades leases and files atomically without touching other work', () => {
  const draft = owned(),
    other = owned('other@example.test'),
    attached = file(draft);
  attempt(draft, attached);
  file(other);
  db.prepare('DELETE FROM source_accounts WHERE id=?').run(draft.accountId);
  expect(db.prepare('SELECT count(*) AS n FROM email_compose_file_leases').get()).toEqual({ n: 0 });
  expect(listEmailFiles(db, other.id)).toHaveLength(1);
});
it('rejects stale revisions and storage keys that could escape owned storage', () => {
  const draft = owned();
  const input = {
    draftId: draft.id,
    accountId: draft.accountId,
    generation: draft.generation,
    revision: 1,
    name: 'a.txt',
    mimeType: 'text/plain',
    size: 1,
    sha256: 'a'.repeat(64),
    storageKey: '../escape',
    now,
  };
  expect(() => addEmailFile(db, input)).toThrow('email-compose-invalid-file');
  expect(() => addEmailFile(db, { ...input, storageKey: 'owned', revision: 2 })).toThrow('email-compose-stale-draft');
});
it('requires a bounded ASCII media type without header controls', () => {
  const draft = owned();
  const input = {
    draftId: draft.id,
    accountId: draft.accountId,
    generation: draft.generation,
    revision: 1,
    name: 'a.txt',
    mimeType: 'text/plain',
    size: 1,
    sha256: 'a'.repeat(64),
    storageKey: 'mime-test',
    now,
  };
  expect(addEmailFile(db, input).mimeType).toBe('text/plain');
  for (const mimeType of [
    '',
    'text/plain\r\nX: injected',
    'text/pla\u0000in',
    'text/π',
    'text/plain; charset=utf-8',
    'text plain',
  ])
    expect(() => addEmailFile(db, { ...input, mimeType })).toThrow('email-compose-invalid-file');
});
