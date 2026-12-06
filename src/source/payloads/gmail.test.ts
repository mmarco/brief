import { describe, expect, it } from 'vitest';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { validateGmailPayload } from './gmail';
import { refusal, variant, type Edit } from './testing';

/** The acceptance fixture with a header, a body part and a downloadable attachment. */
const full = variant(fixturePayload('m1', 'gmail'), (d) => {
  d.threadId = 't1';
  d.participants.push({ role: 'sender', kind: 'email', value: 'b@example.test', name: 'B' });
  d.headers = [{ name: 'Subject', value: 'Subject' }];
  d.attachments = [
    {
      partKey: '1',
      attachmentId: null,
      filename: '',
      mimeType: 'text/html',
      disposition: null,
      contentId: null,
      size: 12,
      bodyFormat: 'html',
      charset: 'utf-8',
      inlineData: '<p>Hello</p>',
    },
    {
      partKey: '2',
      attachmentId: 'att-2',
      filename: 'report.pdf',
      mimeType: 'application/pdf',
      disposition: 'attachment',
      contentId: null,
      size: null,
      bodyFormat: null,
      charset: null,
      inlineData: null,
    },
  ];
});
const check = (edit: Edit): string | null => refusal(() => validateGmailPayload(variant(full, edit)));

describe('validateGmailPayload', () => {
  it('accepts the acceptance fixture and a message with headers and attachments', () => {
    expect(refusal(() => validateGmailPayload(variant(fixturePayload('m1', 'gmail'))))).toBeNull();
    expect(check(() => undefined)).toBeNull();
  });

  it.each<[string, Edit, string]>([
    // The mail fields it shares with Apple Mail run first (mailFields.test.ts covers each code).
    ['participants that are not a list', (d) => (d.participants = null), 'invalid-list'],
    ['a message without an id', (d) => (d.messageId = ''), 'empty-key'],
    ['labels that are not a list', (d) => (d.labels = 'INBOX'), 'invalid-list'],
    ['a label that is not text', (d) => (d.labels = [1]), 'invalid-text'],
    ['headers that are not a list', (d) => (d.headers = {}), 'invalid-list'],
    ['a header that is not an object', (d) => (d.headers = ['Subject: x']), 'invalid-object'],
    ['a header without a text name', (d) => (d.headers[0].name = null), 'invalid-text'],
    ['a header without a text value', (d) => (d.headers[0].value = 3), 'invalid-text'],
    ['attachments that are not a list', (d) => (d.attachments = null), 'invalid-list'],
    ['an attachment that is not an object', (d) => (d.attachments = ['1']), 'invalid-object'],
    ['an attachment without a part key', (d) => (d.attachments[0].partKey = ''), 'empty-key'],
    ['two attachments with one part key', (d) => (d.attachments[1].partKey = '1'), 'duplicate-part-key'],
    ['an attachment without a file name', (d) => (d.attachments[0].filename = null), 'invalid-text'],
    ['an attachment without a mime type', (d) => delete d.attachments[0].mimeType, 'invalid-text'],
    ['a non-text attachment id', (d) => (d.attachments[1].attachmentId = 7), 'invalid-text'],
    ['a non-text inline body', (d) => (d.attachments[0].inlineData = {}), 'invalid-text'],
    ['a negative size', (d) => (d.attachments[0].size = -1), 'invalid-attachment-size'],
    ['a fractional size', (d) => (d.attachments[0].size = 1.5), 'invalid-attachment-size'],
    ['a size given as text', (d) => (d.attachments[0].size = '12'), 'invalid-attachment-size'],
    ['a body part in another format', (d) => (d.attachments[0].bodyFormat = 'markdown'), 'invalid-format'],
  ])('refuses %s', (_case, edit, code) => {
    expect(check(edit)).toBe(code);
  });
});
