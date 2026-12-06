import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { activateAccount } from '../source/sourceRepositoryHelpers';
import { setSourceEnabled } from '../source/sourceAccounts';
import { emailComposeTarget } from './targets';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
it.each(['gmail', 'apple-mail', 'outlook-mail'] as const)(
  'resolves an exact live %s target under its current account fence',
  (provider) => {
    const active = activateAccount(db, provider, 'me@example.test', null, 'unavailable');
    const record = seedRecord(db, provider, 'exact', { accountId: active.account.id });
    expect(emailComposeTarget(db, record.id)).toMatchObject({
      recordId: record.id,
      accountId: active.account.id,
      provider,
      generation: active.connection.generation,
      isDraft: false,
    });
    db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(record.id);
    expect(emailComposeTarget(db, record.id)).toBeNull();
  },
);
it('rejects disabled accounts and non-mail targets without changing source evidence', () => {
  const active = activateAccount(db, 'gmail', 'me@example.test', null, 'unavailable');
  const record = seedRecord(db, 'gmail', 'draft', {
    accountId: active.account.id,
    edit: (payload) => {
      if (payload.source === 'gmail') payload.labels = ['DRAFT'];
    },
  });
  expect(emailComposeTarget(db, record.id)?.isDraft).toBe(true);
  setSourceEnabled(db, active.account.id, false);
  expect(emailComposeTarget(db, record.id)).toBeNull();
  expect(emailComposeTarget(db, seedRecord(db, 'imessage', 'text').id)).toBeNull();
});
