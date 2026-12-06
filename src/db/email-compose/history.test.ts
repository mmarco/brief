import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../index';
import { activateAccount } from '../source/sourceRepositoryHelpers';
import { createEmailDraft, saveEmailDraft } from './drafts';
import { readEmailHistory, readEmailHistoryRevision } from './history';

let db: Db | undefined, directory: string | undefined;
afterEach(() => {
  db?.close();
  if (directory) rmSync(directory, { recursive: true, force: true });
});
it('durably journals successful private revisions and excludes stale saves', () => {
  directory = mkdtempSync(join(tmpdir(), 'brief-email-history-'));
  const path = join(directory, 'brief.db');
  db = open(path);
  const { account, connection } = activateAccount(db, 'gmail', 'me@example.test', null, 'unavailable');
  const fields = { to: '', cc: '', bcc: '', subject: 'Test', markdown: '**Original**' };
  const draft = createEmailDraft(db, {
    provider: 'gmail',
    accountId: account.id,
    generation: connection.generation,
    kind: 'new',
    fields,
    now: 1,
  });
  saveEmailDraft(db, draft.id, 1, { ...fields, markdown: 'Second' }, 2);
  saveEmailDraft(db, draft.id, 1, { ...fields, markdown: 'Stale' }, 3);
  saveEmailDraft(db, draft.id, 2, { ...fields, markdown: 'Third' }, 4);
  db.close();
  db = open(path);
  const first = readEmailHistory(db, draft.id, undefined, 2);
  expect(first.items.map((row) => row.fields.markdown)).toEqual(['Third', 'Second']);
  const next = readEmailHistory(db, draft.id, first.nextCursor!, 2);
  expect(next.items.map((row) => row.fields.markdown)).toEqual(['**Original**']);
  expect(next.nextCursor).toBeNull();
  expect(readEmailHistoryRevision(db, draft.id, 1)?.fields).toEqual(fields);
  expect(() => readEmailHistory(db!, 'different-draft', first.nextCursor!, 2)).toThrow();
  expect(() => readEmailHistory(db!, draft.id, undefined, 51)).toThrow();
  expect(db.prepare('SELECT count(*) AS n FROM source_records').get()).toEqual({ n: 0 });
  db.prepare('DELETE FROM source_accounts WHERE id=?').run(account.id);
  expect(readEmailHistory(db, draft.id).items).toEqual([]);
});
