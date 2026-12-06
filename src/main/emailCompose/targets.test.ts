import { expect, it } from 'vitest';
import { replyAddressing, replyFields, type ComposeHeldMessage } from './targets';
import type { ComposeAccountContext } from './service';

const account: ComposeAccountContext = {
  provider: 'gmail',
  accountId: 'account',
  generation: 1,
  address: 'me@example.test',
  ownAddresses: ['me@example.test', 'alias@example.test'],
};
const held: ComposeHeldMessage = {
  provider: 'gmail',
  accountId: 'account',
  recordId: 'record',
  nativeMessageId: 'native',
  isDraft: false,
  subject: 'A plan',
  replyTo: 'reply@example.test',
  bodyMarkdown: '**Original**\n\nA [link](https://example.test)',
  participants: [
    { role: 'sender', address: 'sender@example.test' },
    { role: 'to', address: 'me@example.test' },
    { role: 'to', address: 'ana@example.test' },
    { role: 'cc', address: 'ANA@example.test' },
    { role: 'cc', address: 'alias@example.test' },
  ],
};
it('quotes actual multiline bodies once and excludes all verified own Reply-To addresses', () => {
  const multiline = { ...held, bodyMarkdown: 'First\n\nThird', replyTo: 'alias@example.test, reply@example.test' };
  const reply = replyFields('reply-all', multiline, account);
  expect(reply.markdown).toBe('\n\n> First\n> \n> Third');
  expect(reply.to).toBe('reply@example.test, ana@example.test');
});
it('honors Reply-To and removes known own addresses and duplicates for Reply all', () => {
  expect(replyFields('reply', held, account)).toMatchObject({
    to: 'reply@example.test',
    cc: '',
    subject: 'Re: A plan',
  });
  const all = replyFields('reply-all', held, account);
  expect(all).toMatchObject({ to: 'reply@example.test, ana@example.test', cc: '', bcc: '' });
  expect(all.markdown.match(/Original/g)).toHaveLength(1);
  expect(all.markdown).toContain('> **Original**');
});
it('answers own outgoing recipients, retains self-only fallback, and forwards without recipients', () => {
  const own = {
    ...held,
    participants: [
      { role: 'sender' as const, address: account.address },
      { role: 'to' as const, address: 'ana@example.test' },
    ],
  };
  expect(replyFields('reply', own, account).to).toBe('ana@example.test');
  expect(
    replyFields('reply', { ...own, participants: [{ role: 'sender', address: account.address }] }, account).to,
  ).toBe(account.address);
  expect(replyFields('forward', held, account)).toMatchObject({ to: '', cc: '', bcc: '', subject: 'Fwd: A plan' });
});
it('refuses draft parents, missing senders and cross-account/provider targets', () => {
  expect(() => replyFields('reply', { ...held, isDraft: true }, account)).toThrow('email-compose-draft-parent');
  expect(() => replyFields('reply', { ...held, accountId: 'other' }, account)).toThrow('email-compose-account-changed');
  expect(() => replyFields('reply', { ...held, participants: [] }, account)).toThrow(
    'email-compose-parent-unavailable',
  );
});
// Value: protects=one addressing rule for the reply preview and the draft (edit-email-recipients D4); fails_when=the
// preview's To, Cc or subject drift from the draft's, or the preview needs a body; why_new=the reply box shows recipients
// before any draft exists; seam=none
it('replyAddressing is the draft addressing without a body', () => {
  const { bodyMarkdown: _body, ...bodiless } = held;
  const own = {
    ...bodiless,
    participants: [
      { role: 'sender' as const, address: 'ALIAS@example.test' },
      { role: 'to' as const, address: 'ana@example.test' },
      { role: 'cc' as const, address: 'ben@example.test' },
    ],
  };
  for (const message of [bodiless, { ...bodiless, replyTo: '' }, own])
    for (const kind of ['reply', 'reply-all', 'forward'] as const) {
      const { to, cc, subject } = replyFields(kind, { ...message, bodyMarkdown: 'Body' }, account);
      expect(replyAddressing(kind, message, account), kind).toEqual({ to, cc, subject });
    }
  expect(replyAddressing('forward', bodiless, account)).toEqual({ to: '', cc: '', subject: 'Fwd: A plan' });
  expect(() => replyAddressing('reply', { ...bodiless, isDraft: true }, account)).toThrow('email-compose-draft-parent');
  expect(() => replyAddressing('reply', { ...bodiless, provider: 'outlook-mail' }, account)).toThrow(
    'email-compose-account-changed',
  );
  expect(() => replyAddressing('reply-all', { ...bodiless, participants: [] }, account)).toThrow(
    'email-compose-parent-unavailable',
  );
});
