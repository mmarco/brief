import { it, expect } from 'vitest';
import { verifiedNativeEffect } from './teamsNativeReceipt';
const conversation = '19:group@thread.v2';
const send = { kind: 'send' as const, conversation, root: null, body: 'test', mentions: [], files: [] };
const message = { id: '100', parent: null, body: 'test', conversation, revision: 2, deleted: false, own: true };
it('requires the id from the native create receipt for the same exact text and recipient', () => {
  expect(verifiedNativeEffect(send, [message], null)).toBe(false);
  expect(verifiedNativeEffect(send, [message], '101')).toBe(false);
  expect(verifiedNativeEffect(send, [message], '100')).toBe(true);
  for (const change of [
    { own: false },
    { parent: 'root' },
    { body: 'changed' },
    { conversation: 'other' },
    { deleted: true },
  ])
    expect(verifiedNativeEffect(send, [{ ...message, ...change }], '100')).toBe(false);
});
it('accepts only a newer own revision on the original row for edit and delete', () => {
  const edit = { kind: 'edit' as const, conversation, message: '100', body: 'test', revision: 1 };
  expect(verifiedNativeEffect(edit, [message], null)).toBe(true);
  expect(verifiedNativeEffect(edit, [{ ...message, revision: 1 }], null)).toBe(false);
  const remove = { kind: 'delete' as const, conversation, message: '100', revision: 1, confirmed: true as const };
  expect(verifiedNativeEffect(remove, [message], null)).toBe(false);
  expect(verifiedNativeEffect(remove, [{ ...message, deleted: true }], null)).toBe(true);
});
