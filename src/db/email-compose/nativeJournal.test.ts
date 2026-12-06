import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../index';
import { activateAccount } from '../source/sourceRepositoryHelpers';
import { createEmailDraft } from './drafts';
import { beginEmailOperation } from './operations';
import { nativeJournalForOperation, persistNativeJournal, type NativeJournalEntry } from './nativeJournal';

let db: Db;
let directory: string;
let entry: NativeJournalEntry;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'brief-native-journal-'));
  db = open(join(directory, 'brief.db'));
  const active = activateAccount(db, 'apple-mail', 'native-authority', null, 'test-account-unavailable');
  const draft = createEmailDraft(db, {
    provider: 'apple-mail',
    accountId: active.account.id,
    generation: active.connection.generation,
    kind: 'new',
    fields: { to: '', cc: '', bcc: '', subject: 'Safe', markdown: 'Body' },
    now: 1,
  });
  const operation = beginEmailOperation(db, draft.id, draft.revision, 'save', 2);
  entry = {
    operationId: operation.id,
    draftId: draft.id,
    accountId: draft.accountId,
    generation: draft.generation,
    localRevision: draft.revision,
    stage: 'prepared',
    candidate: null,
    predecessor: null,
    movedBinding: null,
    at: 3,
  };
});
afterEach(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

describe('durable native replacement journal', () => {
  it('records exact candidate stages without acknowledging providerSavedRevision', () => {
    persistNativeJournal(db, entry);
    const candidate = {
      provider: 'apple-mail' as const,
      accountId: entry.accountId,
      generation: entry.generation,
      nativeAccountId: 'native-authority',
      storeEpoch: '4:5',
      mailboxId: 'imap://native-authority/Drafts',
      messageId: '960',
    };
    persistNativeJournal(db, { ...entry, stage: 'candidate-created', candidate, at: 4 });
    persistNativeJournal(db, { ...entry, stage: 'candidate-verified', candidate, at: 5 });
    expect(nativeJournalForOperation(db, entry.operationId).map((step) => step.stage)).toEqual([
      'prepared',
      'candidate-created',
      'candidate-verified',
    ]);
    const row = db
      .prepare('SELECT provider_saved_revision FROM email_compose_drafts WHERE id=?')
      .get(entry.draftId) as { provider_saved_revision: number | null };
    expect(row.provider_saved_revision).toBeNull();
  });

  it('rejects wrong operation ownership and skipped stages', () => {
    expect(() => persistNativeJournal(db, { ...entry, accountId: 'other' })).toThrow();
    expect(() => persistNativeJournal(db, { ...entry, stage: 'committed' })).toThrow();
    persistNativeJournal(db, entry);
    expect(() => persistNativeJournal(db, entry)).toThrow();
  });
});
