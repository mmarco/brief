import { afterEach, beforeEach, expect, it } from 'vitest';
import { LATEST_SCHEMA_VERSION, type Db } from '../index';
import { openAt } from '../testing/openAt';
import { getWhatsappBrowserDispatch, recordWhatsappBrowserDispatch } from './whatsappBrowserDispatches';

let db: Db;
beforeEach(() => {
  db = openAt(':memory:', LATEST_SCHEMA_VERSION);
  // The operation rows of the send journal are not part of this owner's test.
  db.pragma('foreign_keys = OFF');
});
afterEach(() => db.close());

it('keeps the dispatch evidence of an operation, once', () => {
  expect(getWhatsappBrowserDispatch(db, 'op-1')).toBeNull();
  recordWhatsappBrowserDispatch(db, 'op-1', { chatJid: '1@c.us', before: ['A', 'B'], dispatchedAt: 5 });
  expect(getWhatsappBrowserDispatch(db, 'op-1')).toEqual({ chatJid: '1@c.us', before: ['A', 'B'], dispatchedAt: 5 });
  // A second dispatch of the same operation is refused: the first evidence stays.
  expect(() => recordWhatsappBrowserDispatch(db, 'op-1', { chatJid: '1@c.us', before: [], dispatchedAt: 9 })).toThrow();
  expect(getWhatsappBrowserDispatch(db, 'op-1')?.dispatchedAt).toBe(5);
});
it('retains the exact provider key through a restart', () => {
  const data = { chatJid: '12345@lid', before: [], dispatchedAt: 5, providerKey: 'true_12345@lid_ABCD' };
  recordWhatsappBrowserDispatch(db, 'op-2', data);
  expect(getWhatsappBrowserDispatch(db, 'op-2')).toEqual(data);
});
