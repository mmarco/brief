import { describe, expect, it } from 'vitest';
import { normalizeSlackCookie, normalizeSlackSession } from './slack';

describe('a pasted Slack session (D116)', () => {
  it('takes the d cookie as a browser shows it: with or without `d=`, cut at `;`, URL-encoded as is', () => {
    expect(normalizeSlackCookie('xoxd-a%2Fb%3D')).toBe('xoxd-a%2Fb%3D');
    expect(normalizeSlackCookie('  d=xoxd-a%2Fb%3D; d-s=1700000000; lc=1 ')).toBe('xoxd-a%2Fb%3D');
    expect(normalizeSlackCookie('d=xoxd-a/b+c=')).toBe('xoxd-a/b+c=');
    expect(normalizeSlackCookie('d=;')).toBe('');
  });
  it('accepts only an xoxc token and a cookie of the expected shape', () => {
    const token = 'xoxc-1111-2222-3333-abcdef0123456789';
    expect(normalizeSlackSession(` ${token} `, 'd=xoxd-abcdefgh;x')).toEqual({ token, cookie: 'xoxd-abcdefgh' });
    for (const [t, c] of [
      ['xoxb-1111-2222-EXAMPLE', 'xoxd-abcdefgh'],
      ['xoxp-1-2-3-4', 'xoxd-abcdefgh'],
      [token, 'short'],
      [token, 'xoxd-abc def'],
      [token, 'xoxd-<script>'],
      [`${token}\n`, 'xoxd-abcdefgh\nx'],
      [token, 'x'.repeat(4001)],
      [`xoxc-${'a'.repeat(501)}`, 'xoxd-abcdefgh'],
    ] as const)
      expect(normalizeSlackSession(t, c), `${t.slice(0, 12)} ${c.slice(0, 12)}`).toBeNull();
  });
});
