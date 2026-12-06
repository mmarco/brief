import { describe, expect, it } from 'vitest';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { validateMailFields, validateMailParticipants } from './mailFields';
import { refusal, variant, type Edit } from './testing';

/** Gmail's acceptance fixture with every participant role and a named sender. */
const mail = variant(fixturePayload('m1', 'gmail'), (d) => {
  d.participants = [
    { role: 'sender', kind: 'email', value: 'a@example.test', name: 'A' },
    { role: 'to', kind: 'phone', value: '+15555550100' },
    { role: 'cc', kind: 'handle', value: 'slack:T1:U1' },
    { role: 'bcc', kind: 'email', value: 'c@example.test', name: '' },
  ];
});
const both = (edit: Edit): string | null =>
  refusal(() => {
    const value = variant(mail, edit);
    validateMailParticipants(value);
    validateMailFields(value);
  });

describe('mail fields (Gmail and Apple Mail)', () => {
  it('accept every participant role and kind, and both kinds of fixture', () => {
    expect(both(() => undefined)).toBeNull();
    for (const kind of ['gmail', 'apple-mail'] as const)
      expect(both((d) => Object.assign(d, fixturePayload('m1', kind)))).toBeNull();
  });

  it('accept a thread and missing dates', () => {
    expect(both((d) => Object.assign(d, { threadId: 't1', sentAt: null, receivedAt: null }))).toBeNull();
  });

  it.each<[string, Edit, string]>([
    ['participants that are not a list', (d) => (d.participants = 'a@example.test'), 'invalid-list'],
    ['a participant that is not an object', (d) => (d.participants = ['a@example.test']), 'invalid-object'],
    ['an organizer, which mail never has', (d) => (d.participants[0].role = 'organizer'), 'invalid-role'],
    ['a participant without a role', (d) => delete d.participants[0].role, 'invalid-role'],
    ['an unknown identifier kind', (d) => (d.participants[0].kind = 'url'), 'invalid-identifier'],
    ['an empty identifier', (d) => (d.participants[1].value = ''), 'empty-key'],
    ['an identifier that is not text', (d) => (d.participants[1].value = 15555550100), 'invalid-text'],
    ['a name that is not text', (d) => (d.participants[0].name = null), 'invalid-text'],
    ['a message without an id', (d) => (d.messageId = ''), 'empty-key'],
    ['a thread id that is not text', (d) => (d.threadId = 5), 'invalid-text'],
    ['a sent date that is not an integer', (d) => (d.sentAt = 1.5), 'invalid-date'],
    ['a received date past the representable range', (d) => (d.receivedAt = 8640000000000001), 'invalid-date'],
  ])('refuse %s', (_case, edit, code) => {
    expect(both(edit)).toBe(code);
  });

  it('check participants before the message fields', () => {
    expect(
      both((d) => {
        d.participants[0].role = 'organizer';
        d.messageId = '';
      }),
    ).toBe('invalid-role');
  });
});
