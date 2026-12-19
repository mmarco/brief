import { it, expect, vi } from 'vitest';
import { access, lstat } from 'node:fs/promises';
import { checkLocalAccess, localConnectionChecks } from './localConnectionChecks';
import { open } from '../db/index';
import { ensureSourceAccount, setSourceEnabled } from '../db/source/sourceAccounts';
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs/promises')>()),
  access: vi.fn(),
  lstat: vi.fn(),
}));
it('handles denied local access and a missing vault without scanning files', async () => {
  vi.mocked(access).mockRejectedValueOnce(Object.assign(Error('denied'), { code: 'EPERM' }));
  expect(await checkLocalAccess('/test/messages', false)).toBe('denied');
  vi.mocked(lstat).mockRejectedValueOnce(Object.assign(Error('absent'), { code: 'ENOENT' }));
  expect(await checkLocalAccess('/test/vault', true)).toBe('unavailable');
  expect(access).toHaveBeenCalledTimes(1);
});

// Value: protects=a local source (an Obsidian vault, Messages) whose access check failed one time is checked again
// without the user; fails_when=a failed result stays until the user selects Check all connections, so Settings shows
// "Needs attention" for a vault that imports correctly; why_new=a connected vault can report a false warning; seam=run()
it('checks a failed local account again on reconcile, not more than one time in 30 seconds, and keeps a verified one', async () => {
  const db = open(':memory:');
  try {
    const account = ensureSourceAccount(db, 'imessage', 'local');
    setSourceEnabled(db, account.id, true);
    let now = 1_000_000;
    const changed = vi.fn();
    const checks = localConnectionChecks(
      () => db,
      changed,
      () => '/test/messages',
      () => now,
    );
    vi.mocked(access).mockRejectedValueOnce(Object.assign(Error('absent'), { code: 'ENOENT' }));
    await Promise.all(checks.run());
    expect(checks.get(account.id)).toMatchObject({ phase: 'unavailable', access: 'unavailable' });
    expect(changed).toHaveBeenCalledTimes(1);

    // Reconcile inside the interval: no new check.
    vi.mocked(access).mockClear();
    await Promise.all(checks.run(undefined, true));
    expect(access).not.toHaveBeenCalled();

    // After the interval the failed result is checked again; the shown result stays until the new one is known.
    now += 30_000;
    vi.mocked(access).mockResolvedValueOnce(undefined);
    const pending = checks.run(undefined, true);
    expect(checks.get(account.id)).toMatchObject({ phase: 'unavailable' });
    await Promise.all(pending);
    expect(checks.get(account.id)).toMatchObject({ phase: 'verified', access: 'available' });
    expect(changed).toHaveBeenCalledTimes(2);

    // A verified result is not checked again by reconcile.
    now += 60_000;
    vi.mocked(access).mockClear();
    await Promise.all(checks.run(undefined, true));
    expect(access).not.toHaveBeenCalled();
  } finally {
    db.close();
  }
});

it('does not announce a repeated check that fails the same way', async () => {
  const db = open(':memory:');
  try {
    const account = ensureSourceAccount(db, 'imessage', 'local');
    setSourceEnabled(db, account.id, true);
    let now = 1_000_000;
    const changed = vi.fn();
    const checks = localConnectionChecks(
      () => db,
      changed,
      () => '/test/messages',
      () => now,
    );
    vi.mocked(access).mockRejectedValue(Object.assign(Error('absent'), { code: 'ENOENT' }));
    await Promise.all(checks.run());
    now += 30_000;
    await Promise.all(checks.run(undefined, true));
    expect(changed).toHaveBeenCalledTimes(1);
    expect(checks.get(account.id)).toMatchObject({ phase: 'unavailable' });
  } finally {
    vi.mocked(access).mockReset();
    db.close();
  }
});
