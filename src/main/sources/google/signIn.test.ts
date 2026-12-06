import { expect, it, vi } from 'vitest';
import { GoogleAccountMismatchError } from '../../google/googleConnection.js';
import type { GoogleShared } from './shared.js';
import { GoogleSignIn } from './signIn.js';

it('reports an account mismatch on the requesting row', () => {
  const rowError = vi.fn((_kind: string, message: string) => ({
    id: 'google-calendar',
    status: 'error',
    error: message,
  }));
  const signIn = new GoogleSignIn({ rowError } as unknown as GoogleShared);
  const mismatch = new GoogleAccountMismatchError();
  expect(signIn.signInFailure('google-calendar', mismatch).error).toBe(mismatch.message);
  expect(rowError).toHaveBeenCalledWith('google-calendar', mismatch.message);
});
