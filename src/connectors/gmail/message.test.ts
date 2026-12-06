import { describe, expect, it } from 'vitest';
import { decodeSnippet, headerValue, parseAddressList, type GmailMessage } from './message.js';

function msg(headers: Record<string, string>): GmailMessage {
  return {
    id: 'm1',
    threadId: 't1',
    internalDate: '1800000000000',
    snippet: 's',
    payload: { headers: Object.entries(headers).map(([name, value]) => ({ name, value })) },
  } as GmailMessage;
}

describe('parseAddressList', () => {
  it('handles quoted names, bare addresses, and commas inside quotes', () => {
    expect(parseAddressList('"Lopez, Anna" <a@x.com>, b@y.org, Bob <BOB@z.io>')).toEqual([
      { name: 'Lopez, Anna', email: 'a@x.com' },
      { name: '', email: 'b@y.org' },
      { name: 'Bob', email: 'bob@z.io' },
    ]);
  });
  it('drops invalid entries and handles undefined', () => {
    expect(parseAddressList(undefined)).toEqual([]);
    expect(parseAddressList('undisclosed-recipients:;, <>, nobody')).toEqual([]);
  });
});

describe('decodeSnippet', () => {
  it('does not throw on out-of-range numeric entities (hostile snippet must not abort a backfill)', () => {
    expect(decodeSnippet('a &#99999999; b')).toBe('a &#99999999; b');
    expect(decodeSnippet('a &#xFFFFFFFF; b')).toBe('a &#xFFFFFFFF; b');
    expect(decodeSnippet('ok &#65;')).toBe('ok A');
  });

  it('decodes numeric + named entities and strips zero-width characters', () => {
    expect(decodeSnippet('a &#39;b&#39; &amp; &lt;c&gt; &#x41; ​​')).toBe("a 'b' & <c> A");
    expect(decodeSnippet(undefined)).toBe('');
  });
});

describe('parseAddressList — RFC 5322 quoted-pair', () => {
  it('a backslash-escaped quote inside a display name does not split the address', () => {
    const out = parseAddressList('"Smith \\"Bob\\", Jr" <bob@corp.example>, carol@icloud.com');
    expect(out).toEqual([
      { name: 'Smith "Bob", Jr', email: 'bob@corp.example' },
      { name: '', email: 'carol@icloud.com' },
    ]);
  });
});

describe('headerValue — malformed header entries', () => {
  it('skips an entry without a name instead of throwing', () => {
    const m = msg({ Subject: 'hi' });
    (m.payload!.headers as unknown[]).unshift({ value: 'orphan' }, null);
    expect(headerValue(m, 'Subject')).toBe('hi');
  });
});
