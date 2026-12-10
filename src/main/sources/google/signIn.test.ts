import { expect, it, vi } from 'vitest';
import type { GoogleShared } from './shared.js';
import { GoogleSignIn } from './signIn.js';

it('writes no error text when the browser sign-in throws: the connect block states `failed`', async () => {
  const lost = Object.assign(new Error('page text'), { name: 'BrowserSignInNeededError' });
  const setStatus = vi.fn((id: string, status: string, error?: string) => ({ id, status, error }));
  const rowError = vi.fn((id: string, message: string) => ({ id, status: 'error', error: message }));
  const settleRow = vi.fn((id: string) => ({ id, status: 'not-connected' }));
  const signIn = new GoogleSignIn({
    ctx: { setStatus, runs: { controller: () => null, hold: () => undefined, drop: () => undefined } },
    browser: {
      signIn: async () => {
        throw lost;
      },
      state: () => null,
    },
    rowError,
    settleRow,
  } as unknown as GoogleShared);
  expect((await signIn.connect('google-calendar')).error).toBeUndefined();
  expect(rowError).not.toHaveBeenCalled();
  expect(setStatus).not.toHaveBeenCalled();
});

it('refuses Connect while main has no browser session, and opens no window', async () => {
  const rowError = vi.fn((id: string, message: string) => ({ id, status: 'error', error: message }));
  const signIn = new GoogleSignIn({ ctx: {}, browser: null, rowError } as unknown as GoogleShared);
  expect((await signIn.connect('gmail')).error).toBe(
    'Google Chrome is necessary for Gmail. Install Google Chrome, then try again.',
  );
});
