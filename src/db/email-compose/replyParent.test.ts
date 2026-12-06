import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { activateAccount } from '../source/sourceRepositoryHelpers';
import { heldReplyParent } from './replyParent';

let db: Db, accountId: string;
beforeEach(() => {
  db = open(':memory:');
  accountId = activateAccount(db, 'gmail', 'me@example.test', null, 'unavailable').account.id;
});
afterEach(() => db.close());

const gmail = (key: string, labels: string[], threadId: string | null, headers: { name: string; value: string }[]) =>
  seedRecord(db, 'gmail', key, {
    accountId,
    edit: (payload) => {
      if (payload.source !== 'gmail') return;
      payload.labels = labels;
      payload.threadId = threadId;
      payload.headers = headers;
    },
  });
const draft = (inReplyTo = '<parent@example.test>') =>
  gmail('draft-1', ['DRAFT'], 'thread-1', [{ name: 'In-Reply-To', value: inReplyTo }]);

it('names the one held message in the draft thread whose Message-ID is its In-Reply-To', () => {
  const held = draft();
  const parent = gmail('parent-1', ['INBOX'], 'thread-1', [{ name: 'Message-ID', value: '<parent@example.test>' }]);
  gmail('other-1', ['INBOX'], 'thread-1', [{ name: 'Message-ID', value: '<other@example.test>' }]);
  expect(heldReplyParent(db, held.id, '<parent@example.test>')).toBe(parent.id);
  expect(heldReplyParent(db, held.id, 'parent@example.test')).toBe(parent.id);
});

it('chooses no parent for an unheld, duplicated, draft-only or absent In-Reply-To', () => {
  const held = draft();
  expect(heldReplyParent(db, held.id, '<parent@example.test>')).toBeNull();
  gmail('copy-draft', ['DRAFT'], 'thread-1', [{ name: 'Message-ID', value: '<parent@example.test>' }]);
  expect(heldReplyParent(db, held.id, '<parent@example.test>')).toBeNull();
  gmail('parent-1', ['INBOX'], 'thread-1', [{ name: 'Message-ID', value: '<parent@example.test>' }]);
  gmail('parent-2', ['INBOX'], 'thread-1', [{ name: 'Message-ID', value: '<parent@example.test>' }]);
  expect(heldReplyParent(db, held.id, '<parent@example.test>')).toBeNull();
  expect(heldReplyParent(db, held.id, null)).toBeNull();
  expect(heldReplyParent(db, held.id, '')).toBeNull();
  expect(heldReplyParent(db, 'gmail:missing', '<parent@example.test>')).toBeNull();
});
