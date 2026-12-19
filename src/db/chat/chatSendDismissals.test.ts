import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { dismissChatSend, dismissedChatSends, listDismissedChatSends } from './chatSendDismissals';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

const rows = () => db.prepare('SELECT source, operation_id, reason FROM chat_send_dismissals ORDER BY source').all();

it('dismiss is idempotent', () => {
  dismissChatSend(db, { source: 'whatsapp', operationId: 'op-1' });
  const first = db.prepare('SELECT dismissed_at FROM chat_send_dismissals').pluck().get();
  dismissChatSend(db, { source: 'whatsapp', operationId: 'op-1' });
  expect(rows()).toEqual([{ source: 'whatsapp', operation_id: 'op-1', reason: 'user' }]);
  expect(db.prepare('SELECT dismissed_at FROM chat_send_dismissals').pluck().get()).toBe(first);
  expect(dismissedChatSends(db, 'whatsapp', ['op-1', 'op-2'])).toEqual(new Set(['op-1']));
});

it('a part id is dismissed only for its own source', () => {
  dismissChatSend(db, { source: 'slack', operationId: 'same-id' });
  expect(dismissedChatSends(db, 'imessage', ['same-id'])).toEqual(new Set());
  expect(dismissedChatSends(db, 'slack', ['same-id'])).toEqual(new Set(['same-id']));
  expect(dismissedChatSends(db, 'slack', [])).toEqual(new Set());
});

it('a user dismissal never replaces an upgrade row', () => {
  db.prepare(
    "INSERT INTO chat_send_dismissals(source,operation_id,dismissed_at,reason) VALUES('imessage','old',1,'upgrade')",
  ).run();
  dismissChatSend(db, { source: 'imessage', operationId: 'old' });
  expect(rows()).toEqual([{ source: 'imessage', operation_id: 'old', reason: 'upgrade' }]);
});

it('the reader read answers each hidden part of the asked ones, with its reason', () => {
  dismissChatSend(db, { source: 'whatsapp', operationId: 'a' });
  db.prepare(
    "INSERT INTO chat_send_dismissals(source,operation_id,dismissed_at,reason) VALUES('whatsapp','c',1,'upgrade')",
  ).run();
  const rows = listDismissedChatSends(db, { source: 'whatsapp', operationIds: ['a', 'b', 'c'] });
  expect([...rows].sort((x, y) => x.operationId.localeCompare(y.operationId))).toEqual([
    { operationId: 'a', reason: 'user' },
    { operationId: 'c', reason: 'upgrade' },
  ]);
  expect(listDismissedChatSends(db, { source: 'whatsapp', operationIds: [] })).toEqual([]);
});
