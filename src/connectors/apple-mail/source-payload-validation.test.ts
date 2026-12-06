import { it, expect } from 'vitest';
import { validatePayload, type SourcePayloads } from '../../source/contract';
import { fixturePayload } from '../../index/testing/sourceFixture';

it('rejects invalid Apple Mail identity, flags, coverage and attachment ranges before ingestion', () => {
  const payload = (): SourcePayloads['apple-mail'] => ({
    ...(fixturePayload('1', 'apple-mail') as SourcePayloads['apple-mail']),
    attachments: [
      {
        partKey: '1',
        filename: 'file',
        mimeType: 'application/octet-stream',
        disposition: null,
        contentId: null,
        size: null,
        bodyFormat: null,
        charset: null,
        locator: { path: 'account/message', start: 0, end: 3, encoding: 'binary', fingerprint: 'current' },
      },
    ],
  });
  const valid = payload();
  expect(() => validatePayload(valid, 'apple-mail')).not.toThrow();
  for (const [change, error] of [
    [
      (p: SourcePayloads['apple-mail']) => {
        p.sourceMessageId = 'not-an-integer';
      },
      'invalid-mail-message-id',
    ],
    [
      (p: SourcePayloads['apple-mail']) => {
        p.flags = Number.MAX_SAFE_INTEGER + 1;
      },
      'invalid-mail-flags',
    ],
    [
      (p: SourcePayloads['apple-mail']) => {
        Reflect.set(p, 'read', 1);
      },
      'invalid-mail-flags',
    ],
    [
      (p: SourcePayloads['apple-mail']) => {
        Reflect.set(p, 'attachmentCoverage', 'guessed');
      },
      'invalid-attachment-coverage',
    ],
    [
      (p: SourcePayloads['apple-mail']) => {
        p.attachments.push({ ...p.attachments[0]! });
      },
      'invalid-attachment-part',
    ],
    [
      (p: SourcePayloads['apple-mail']) => {
        p.attachments[0]!.size = -1;
      },
      'invalid-attachment-size',
    ],
    [
      (p: SourcePayloads['apple-mail']) => {
        p.attachments[0]!.locator!.start = -1;
      },
      'invalid-attachment-range',
    ],
    [
      (p: SourcePayloads['apple-mail']) => {
        p.attachments[0]!.locator!.end = -1;
      },
      'invalid-attachment-range',
    ],
  ] as const) {
    const value = payload();
    change(value);
    expect(() => validatePayload(value, 'apple-mail')).toThrow(error);
  }
});
