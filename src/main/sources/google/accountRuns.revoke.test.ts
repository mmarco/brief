import { expect, it, vi } from 'vitest';
const forgotten = vi.hoisted(() => [] as string[]);
vi.mock('./group.js', () => ({
  googleConnection: () => ({ forget: (key: string) => forgotten.push(key) }),
  resolveGogBinaryPath: () => '',
  gogHomeDir: () => '',
  gmailFixtureMode: () => false,
  gmailCredentials: () => null,
  gmailCipher: () => null,
  gmailNotConfigured: () => '',
}));
import { RunSlots } from '../runSlots.js';
import type { SourceContext } from '../context.js';
import type { GoogleShared } from './shared.js';
import { GoogleAccountRuns } from './accountRuns.js';

// Value: protects=a credential Google revokes while two of an account's apps import marks every app of that account reconnect-required and never another account (show-import-progress D6); fails_when=a revoke reaches only the app that saw it, or a second concurrent revoke restores state; why_new=one account's apps never ran concurrently before; seam=group.js (credential store)
it('a revoke during two concurrent runs makes both reconnect-required', () => {
  const marks: Array<[string, string, unknown]> = [];
  const owner = new GoogleAccountRuns({
    ctx: { db: undefined, runs: new RunSlots() } as unknown as SourceContext,
    mark: (kind, key, next) => marks.push([kind, key, next]),
    behavior: () => {
      throw new Error('a revoke never reaches the source behavior');
    },
    rowError: vi.fn(),
    settleRow: vi.fn(),
    self: {} as GoogleShared,
  });
  const revoked = Object.assign(new Error('invalid_grant'), { name: 'GmailAuthRevokedError' });
  owner.failure('gmail', 'me@example.com', revoked);
  owner.failure('google-drive', 'me@example.com', revoked);
  const last = new Map(marks.map(([kind, key, next]) => [`${kind}:${key}`, next]));
  for (const kind of ['gmail', 'google-calendar', 'google-contacts', 'google-drive'])
    expect(last.get(`${kind}:me@example.com`)).toMatchObject({ state: 'reconnect-needed' });
  expect(marks.every(([, key]) => key === 'me@example.com')).toBe(true);
  expect(forgotten).toEqual(['me@example.com', 'me@example.com']);
});
