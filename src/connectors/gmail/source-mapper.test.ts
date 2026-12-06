import { describe, it, expect } from 'vitest';
import { mapGmailSource, validateGmailResource } from './source-mapper';
const options = { selfEmail: 'me@example.test', workDomains: ['work.test'] };
const raw = () => ({
  id: 'abc',
  internalDate: '100',
  labelIds: ['INBOX'],
  payload: {
    partId: '',
    mimeType: 'text/html',
    headers: [
      { name: 'Subject', value: 'Hello' },
      { name: 'From', value: '"Smith, A" <a@work.test>' },
      { name: 'To', value: 'a@work.test' },
      { name: 'Cc', value: 'a@work.test' },
      { name: 'Bcc', value: 'hidden@work.test' },
      { name: 'X-Duplicate', value: 'one' },
      { name: 'X-Duplicate', value: 'two' },
    ],
    body: { data: Buffer.from('<p>Hello</p>').toString('base64url') },
  },
});
describe('source Gmail mapper', () => {
  it('preserves headers whose empty values gog omits, while rejecting non-string values', () => {
    const input = {
      ...raw(),
      payload: { ...raw().payload, headers: [{ name: 'X-Empty' }, { name: 'X-Empty', value: '' }] },
    };
    expect(mapGmailSource(validateGmailResource(input, 'abc'), options).headers).toEqual([
      { name: 'X-Empty', value: '' },
      { name: 'X-Empty', value: '' },
    ]);
    expect(() =>
      validateGmailResource({ ...raw(), payload: { headers: [{ name: 'X-Invalid', value: 12 }] } }, 'abc'),
    ).toThrow('invalid-gmail-header-value');
  });
  it('accepts an omitted root part ID but still rejects missing child identities', () => {
    const input = raw();
    const { partId: _, ...payload } = input.payload;
    const mapped = mapGmailSource(validateGmailResource({ ...input, payload }, 'abc'), options);
    expect(mapped.body).toBe('<p>Hello</p>');
    expect(mapped.bodyStatus).toBe('ok');
    expect(() =>
      mapGmailSource(
        validateGmailResource({ id: 'abc', payload: { mimeType: 'multipart/mixed', parts: [payload] } }, 'abc'),
        options,
      ),
    ).toThrow('missing-gmail-part-id');
  });
  // Gmail reports a time before 1970 as a negative internalDate; one such message stopped every check of its account.
  it('keeps a negative internalDate as the received time', () => {
    const p = mapGmailSource(validateGmailResource({ ...raw(), internalDate: '-1000' }, 'abc'), options);
    expect(p.receivedAt).toBe(-1000);
    expect(p.timestamp).toBe(-1000);
  });
  it('preserves fields and roles without synthesizing absent dates or thread identity', () => {
    const input = raw(),
      p = mapGmailSource(validateGmailResource(input, 'abc'), options);
    expect(p.threadId).toBeNull();
    expect(p.sentAt).toBeNull();
    expect(p.receivedAt).toBe(100);
    expect(p.headers).toEqual(input.payload.headers);
    expect(p.participants.map((x) => x.role)).toEqual(['sender', 'to', 'cc', 'bcc']);
    expect(p.context).toBe('work');
    expect(p.body).toBe('<p>Hello</p>');
    expect(p.bodyStatus).toBe('ok');
  });
  it("leaves the user's other Google accounts out of the counterparts (add-multiple-google-accounts)", () => {
    const from = (sender: string, to: string) => ({
      ...raw(),
      payload: {
        ...raw().payload,
        headers: [
          { name: 'From', value: sender },
          { name: 'To', value: to },
        ],
      },
    });
    const own = { ...options, workDomains: [], ownAddresses: ['me@example.test', 'me@corp.test'] };
    expect(mapGmailSource(validateGmailResource(from('me@corp.test', 'me@example.test'), 'abc'), own).context).toBe(
      'ambiguous',
    );
    expect(mapGmailSource(validateGmailResource(from('ana@corp.test', 'me@example.test'), 'abc'), own).context).toBe(
      'work',
    );
    expect(
      mapGmailSource(validateGmailResource(from('ana@corp.test', 'me@example.test'), 'abc'), {
        ...options,
        workDomains: [],
      }).context,
    ).toBe('ambiguous');
  });
  it('distinguishes deferred selected bodies from attached documents and malformed bytes', () => {
    const msg = {
      id: 'abc',
      payload: {
        partId: '',
        mimeType: 'multipart/mixed',
        parts: [
          { partId: '0', mimeType: 'text/html', body: { attachmentId: 'body', size: 100 } },
          {
            partId: '1',
            mimeType: 'application/pdf',
            filename: 'report.pdf',
            body: { attachmentId: 'pdf', size: 8 * 1024 ** 3 },
          },
        ],
      },
    };
    const p = mapGmailSource(validateGmailResource(msg, 'abc'), options);
    expect(p.bodyStatus).toBe('not-downloaded');
    expect(p.bodyFormat).toBe('html');
    expect(p.attachments.map((a) => a.bodyFormat)).toEqual(['html', null]);
    expect(p.timestamp).toBeNull();
    const malformed = raw();
    malformed.payload.body.data = '%%%%';
    expect(mapGmailSource(validateGmailResource(malformed, 'abc'), options).bodyStatus).toBe('failed');
  });
  it('rejects missing payloads, identity mismatch, malformed headers and nested MIME overflow', () => {
    for (const input of [
      { id: 'abc' },
      { ...raw(), id: 'other' },
      { ...raw(), payload: { headers: [{ name: 1, value: 'x' }] } },
    ])
      expect(() => validateGmailResource(input, 'abc')).toThrow();
    let part: unknown = { partId: '0' };
    for (let i = 0; i < 22; i++) part = { parts: [part] };
    expect(() => validateGmailResource({ id: 'abc', payload: part }, 'abc')).toThrow('gmail-mime-complexity');
  });
  it('never selects a forwarded attachment subtree as the body', () => {
    const p = mapGmailSource(
      validateGmailResource(
        {
          id: 'abc',
          payload: {
            partId: '',
            parts: [
              { partId: '0', mimeType: 'text/plain', body: { data: Buffer.from('Original').toString('base64url') } },
              {
                partId: '1',
                mimeType: 'message/rfc822',
                filename: 'forward.eml',
                body: { attachmentId: 'forward' },
                parts: [
                  { partId: '1.0', mimeType: 'text/html', body: { data: Buffer.from('WRONG').toString('base64url') } },
                ],
              },
            ],
          },
        },
        'abc',
      ),
      options,
    );
    expect(p.body).toBe('Original');
    expect(p.attachments).toHaveLength(1);
  });
});
it('reports encrypted, empty and partial bodies and honors context overrides', () => {
  const map = (payload: unknown) => mapGmailSource(validateGmailResource({ id: 'abc', payload }, 'abc'), options);
  expect(map({ partId: '', mimeType: 'application/pkcs7-mime', body: { attachmentId: 'encrypted' } }).bodyStatus).toBe(
    'encrypted',
  );
  expect(map({ partId: '', mimeType: 'text/plain', body: { size: 0 } }).bodyStatus).toBe('source-empty');
  expect(
    map({
      partId: '',
      mimeType: 'multipart/mixed',
      parts: ['0', '1'].map((partId) => ({
        partId,
        mimeType: 'text/plain',
        body: { data: Buffer.from('section').toString('base64url') },
      })),
    }).bodyStatus,
  ).toBe('partial');
  for (const contextOverride of ['personal', 'work', 'ambiguous'] as const)
    expect(mapGmailSource(validateGmailResource(raw(), 'abc'), { ...options, contextOverride }).context).toBe(
      contextOverride,
    );
});
it('links to the message in Gmail on the web, choosing the account by address', () => {
  // Gmail's /mail/u/N/ takes an account index only: an address there is a 404.
  expect(mapGmailSource(validateGmailResource(raw(), 'abc'), options).deepLink).toBe(
    'https://mail.google.com/mail/?authuser=me%40example.test#all/abc',
  );
  expect(mapGmailSource(validateGmailResource(raw(), 'abc'), { ...options, selfEmail: null }).deepLink).toBe(
    'https://mail.google.com/mail/u/0/#all/abc',
  );
});
