import { describe, expect, it } from 'vitest';
import { classifyVerificationRead, verifyBrowserIdentity } from './verificationRead';

describe('verification identity read', () => {
  it('releases a queued check when cancelled while the browser session is starting', async () => {
    const controller = new AbortController();
    const result = verifyBrowserIdentity(
      () => new Promise(() => {}),
      { provider: 'google', accountKey: 'one', generation: 1 },
      controller.signal,
    );
    controller.abort();
    await expect(result).resolves.toBe('unavailable');
  });

  it('accepts only the exact identity', () => {
    expect(
      classifyVerificationRead('one', { kind: 'signed-in', identity: { accountKey: 'two' } }, [{ accountKey: 'one' }]),
    ).toBe('verified');
    expect(
      classifyVerificationRead('one', { kind: 'signed-in', identity: { accountKey: 'two' } }, [{ accountKey: 'two' }]),
    ).toBe('unavailable');
    expect(classifyVerificationRead('one', { kind: 'signed-out' }, [{ accountKey: 'two' }])).toBe('unavailable');
  });

  it('requires an explicit sign-out and treats a slow page as inconclusive', () => {
    expect(classifyVerificationRead('one', { kind: 'signed-out' }, [])).toBe('sign-in-needed');
    expect(classifyVerificationRead('one', { kind: 'needs-update' }, [])).toBe('unavailable');
  });
});
