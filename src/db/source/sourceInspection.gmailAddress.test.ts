/**
 * The address a Gmail account is named by where Brief asks Google for it (add-gmail-compose R57c): the account key
 * (its Google address), whatever label the account carries.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { ensureSourceAccount } from './sourceAccounts';
import { inspectContent, inspectionSummaries } from './sourceInspection';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

// Value: protects=R57c, the compose-grant dialog names the Google account Google will ask about, never a custom label;
// fails_when=a labelled account reaches the dialog by its label; why_new=final fix wave D3; seam=GmailDetail and the
// Gmail summary
it('a Gmail detail and summary carry the account address beside a custom label', () => {
  const record = seedRecord(db, 'gmail', 'm1', { accountKey: 'me@gmail.com' });
  ensureSourceAccount(db, 'gmail', 'me@gmail.com', 'Work mail');
  const detail = inspectContent(db, record.id);
  expect(detail?.source).toBe('gmail');
  expect(detail?.accountLabel).toBe('Work mail');
  expect(detail?.source === 'gmail' ? detail.accountAddress : null).toBe('me@gmail.com');
  const summary = inspectionSummaries(db).find((s) => s.source === 'gmail');
  expect(summary).toMatchObject({ label: 'Work mail', address: 'me@gmail.com' });
});
