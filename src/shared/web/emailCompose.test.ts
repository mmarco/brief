import { describe, expect, it } from 'vitest';
import {
  formatRecipients,
  isSendable,
  parseAddressList,
  recipientEntries,
  type ComposeFields,
  type RecipientEntry,
} from './emailCompose';

const fields: ComposeFields = { to: 'ana@example.com', cc: '', bcc: '', subject: 'Hello', markdown: '**Hello**' };

describe('mail composition validation', () => {
  it('keeps invalid entries visible alongside parsed addresses', () => {
    expect(parseAddressList('"Doe, Ana" <ana@example.com>; bad@')).toEqual({
      valid: ['ana@example.com'],
      invalid: ['bad@'],
    });
  });

  it('allows a Cc or Bcc recipient but requires at least one recipient to send', () => {
    expect(isSendable({ ...fields, to: '' })).toBe(false);
    expect(isSendable({ ...fields, to: '', cc: 'ana@example.com' })).toBe(true);
    expect(isSendable({ ...fields, to: '', bcc: 'ana@example.com' })).toBe(true);
  });

  it('blocks invalid recipients even when another field is valid', () => {
    expect(isSendable({ ...fields, bcc: 'bad@' })).toBe(false);
  });

  it('blocks empty or out-of-bounds authoring fields', () => {
    expect(isSendable({ ...fields, markdown: ' \n ' })).toBe(false);
    expect(isSendable({ ...fields, subject: ' ' })).toBe(false);
    expect(isSendable({ ...fields, subject: 'x'.repeat(10_001) })).toBe(false);
    expect(isSendable({ ...fields, markdown: 'x'.repeat(1_048_577) })).toBe(false);
    expect(isSendable(fields)).toBe(true);
  });
});

describe('recipient entries', () => {
  const entry = (address: string, name: string | null = null): RecipientEntry => ({
    raw: name === null ? address : `${name} <${address}>`,
    address,
    name,
    valid: true,
  });

  it('splits commas, semicolons and newlines', () => {
    expect(recipientEntries('ana@x.example, ben@y.example;cy@z.example\ndee@w.example\r\n ,; ')).toEqual([
      entry('ana@x.example'),
      entry('ben@y.example'),
      entry('cy@z.example'),
      entry('dee@w.example'),
    ]);
    expect(recipientEntries('Ana Ruiz <ana@x.example>; <ben@y.example>')).toEqual([
      entry('ana@x.example', 'Ana Ruiz'),
      { raw: '<ben@y.example>', address: 'ben@y.example', name: null, valid: true },
    ]);
  });

  it('keeps quoted names with commas', () => {
    expect(recipientEntries('"Ruiz, Ana" <ana@x.example>')).toEqual([
      { raw: '"Ruiz, Ana" <ana@x.example>', address: 'ana@x.example', name: 'Ruiz, Ana', valid: true },
    ]);
  });

  it('marks invalid entries', () => {
    expect(recipientEntries('not-an-address, Ana <ana@>, ben@y.example')).toEqual([
      { raw: 'not-an-address', address: 'not-an-address', name: null, valid: false },
      { raw: 'Ana <ana@>', address: 'ana@', name: 'Ana', valid: false },
      entry('ben@y.example'),
    ]);
  });

  it('formats names that need quoting', () => {
    expect(
      formatRecipients([
        entry('ana@x.example', 'Ruiz, Ana'),
        entry('ben@y.example', 'Ben Ode'),
        entry('cy@z.example'),
        entry('dee@w.example', 'Dee <Ops>; "West"'),
        { raw: 'not-an-address', address: 'not-an-address', name: null, valid: false },
      ]),
    ).toBe(
      '"Ruiz, Ana" <ana@x.example>, Ben Ode <ben@y.example>, cy@z.example, "Dee <Ops>; West" <dee@w.example>, not-an-address',
    );
    expect(formatRecipients([])).toBe('');
  });

  it('round-trips through parseAddressList', () => {
    for (const text of [
      '"Ruiz, Ana" <ana@x.example>; ben@y.example\nnot-an-address',
      'Ana Ruiz <ana@northwind.example>, ben@y.example; not-an-address',
      ' "Ode; Ben" <ben@y.example> , <cy@z.example>',
    ]) {
      const entries = recipientEntries(text);
      const valid = entries.filter((e) => e.valid).map((e) => e.address);
      expect(parseAddressList(formatRecipients(entries)).valid).toEqual(valid);
      expect(recipientEntries(formatRecipients(entries))).toEqual(
        entries.map((e) => ({ ...e, raw: recipientEntries(formatRecipients([e]))[0]!.raw })),
      );
    }
    const named = recipientEntries(formatRecipients([entry('dee@w.example', 'Dee <Ops>; "West"')]));
    expect(named).toMatchObject([{ address: 'dee@w.example', name: 'Dee <Ops>; West', valid: true }]);
    // An unbalanced quote in an invalid entry must not swallow the chips after it, and the entry must stay one
    // invalid entry: never become a valid address, never split.
    for (const typed of ['"Ana', '"ana@x.example', '"Ana, ana@x.example', '"a, b', '"Ruiz, Ana" <bad"']) {
      const stray = [...recipientEntries(typed), entry('ben@y.example')];
      expect(
        stray.map((e) => e.valid),
        typed,
      ).toEqual([false, true]);
      const text = formatRecipients(stray);
      expect(text, typed).toBe(`${typed}", ben@y.example`);
      expect(parseAddressList(text), typed).toEqual({ valid: ['ben@y.example'], invalid: [`${typed}"`] });
      expect(
        recipientEntries(text).map((e) => e.valid),
        typed,
      ).toEqual([false, true]);
    }
  });
});
