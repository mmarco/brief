import { describe, expect, it } from 'vitest';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { validateAppleMailPayload } from './apple-mail';
import { refusal, variant, type Edit } from './testing';

/** The acceptance fixture with headers, an embedded part and a server-only attachment. */
const full = variant(fixturePayload('m1', 'apple-mail'), (d) => {
  d.rfcMessageId = '<m1@example.test>';
  d.sourceMessageId = '-9007199254740993';
  d.flags = 8590195713;
  d.read = true;
  d.flagged = true;
  d.headers = [{ name: 'Message-ID', value: '<m1@example.test>' }];
  d.attachmentCoverage = 'unknown';
  d.attachments = [
    {
      partKey: '1.2',
      filename: 'note.txt',
      mimeType: 'text/plain',
      disposition: 'inline',
      contentId: '<c1>',
      size: 0,
      bodyFormat: 'text',
      charset: 'utf-8',
      locator: { path: 'Messages/1.emlx', start: 10, end: 10, encoding: 'base64', fingerprint: 'sha256:1' },
    },
    {
      partKey: '2',
      filename: '',
      mimeType: 'application/pdf',
      disposition: null,
      contentId: null,
      size: null,
      bodyFormat: null,
      charset: null,
      locator: null,
    },
  ];
});
const check = (edit: Edit): string | null => refusal(() => validateAppleMailPayload(variant(full, edit)));
const locator =
  (field: string, to: unknown): Edit =>
  (d) =>
    (d.attachments[0].locator[field] = to);

describe('validateAppleMailPayload', () => {
  it('accepts the acceptance fixture and a message with headers and attachments', () => {
    expect(refusal(() => validateAppleMailPayload(variant(fixturePayload('m1', 'apple-mail'))))).toBeNull();
    expect(check(() => undefined)).toBeNull();
  });

  it.each<[string, Edit, string]>([
    // The mail fields it shares with Gmail run first (mailFields.test.ts covers each code).
    ['a participant with an unknown role', (d) => (d.participants[0].role = 'from'), 'invalid-role'],
    ['a message without an id', (d) => (d.messageId = null), 'invalid-text'],
    ['a message without a mailbox', (d) => (d.mailboxKey = ''), 'empty-key'],
    ['a message without a store', (d) => (d.storeKey = null), 'invalid-text'],
    ['an RFC message id that is not text', (d) => (d.rfcMessageId = 1), 'invalid-text'],
    ['a store message id that is not an integer', (d) => (d.sourceMessageId = '12a'), 'invalid-mail-message-id'],
    ['a store message id given as a number', (d) => (d.sourceMessageId = 12), 'invalid-mail-message-id'],
    ['flags that are not an integer', (d) => (d.flags = 1.5), 'invalid-mail-flags'],
    ['a read flag that is not a boolean', (d) => (d.read = 1), 'invalid-mail-flags'],
    ['a flagged flag that is missing', (d) => delete d.flagged, 'invalid-mail-flags'],
    ['headers that are not a list', (d) => (d.headers = null), 'invalid-list'],
    ['a header that is not an object', (d) => (d.headers = [['Subject', 'x']]), 'invalid-object'],
    ['a header with an empty name', (d) => (d.headers[0].name = ''), 'empty-key'],
    ['a header without a text value', (d) => (d.headers[0].value = null), 'invalid-text'],
    ['an unknown attachment coverage', (d) => (d.attachmentCoverage = 'partial'), 'invalid-attachment-coverage'],
    ['attachments that are not a list', (d) => (d.attachments = {}), 'invalid-list'],
    ['an attachment that is not an object', (d) => (d.attachments = [null]), 'invalid-object'],
    ['a part key that is not text', (d) => (d.attachments[0].partKey = 1), 'invalid-text'],
    ['an empty part key', (d) => (d.attachments[0].partKey = ''), 'invalid-attachment-part'],
    ['two attachments with one part key', (d) => (d.attachments[1].partKey = '1.2'), 'invalid-attachment-part'],
    ['an attachment without a file name', (d) => (d.attachments[1].filename = null), 'invalid-text'],
    ['an attachment with an empty mime type', (d) => (d.attachments[1].mimeType = ''), 'empty-key'],
    ['a disposition that is not text', (d) => (d.attachments[0].disposition = true), 'invalid-text'],
    ['a content id that is not text', (d) => (d.attachments[0].contentId = 1), 'invalid-text'],
    ['a charset that is not text', (d) => (d.attachments[0].charset = []), 'invalid-text'],
    ['a negative size', (d) => (d.attachments[0].size = -1), 'invalid-attachment-size'],
    ['a body part in another format', (d) => (d.attachments[0].bodyFormat = 'rtf'), 'invalid-format'],
    ['a locator that is not an object', (d) => (d.attachments[0].locator = 'Messages/1.emlx'), 'invalid-object'],
    ['a locator without a path', locator('path', ''), 'empty-key'],
    ['a locator without a fingerprint', locator('fingerprint', undefined), 'invalid-text'],
    ['a locator without an encoding', locator('encoding', null), 'invalid-text'],
    ['a locator starting before the file', locator('start', -1), 'invalid-attachment-range'],
    ['a locator ending before it starts', locator('end', 9), 'invalid-attachment-range'],
    ['a locator with a fractional end', locator('end', 10.5), 'invalid-attachment-range'],
  ])('refuses %s', (_case, edit, code) => {
    expect(check(edit)).toBe(code);
  });
});
