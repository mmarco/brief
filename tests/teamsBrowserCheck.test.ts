import { checkTeamsSession } from '../scripts/lib/browserSessionCheck/teams';
import type { BrowserSession } from '../src/main/browser-session';
import { expect, it, vi } from 'vitest';
import { PROVIDER_ORIGINS } from '../src/shared/node/browser-session/providerOrigins';
import { CHECK_SOURCES } from '../scripts/browser-session-check';
import { checkReadPositions } from '../scripts/lib/browserSessionCheck/teamsHistoryDiagnose';
it('discards drift, writes and switched identities in cache-only checks', async () => {
  expect(CHECK_SOURCES['teams-positions']).toBeTypeOf('function');
  const read = vi
    .fn()
    .mockResolvedValueOnce({ verified: 1, signature: 'a' })
    .mockResolvedValue({ verified: 2, signature: 'b' });
  const identity = vi.fn().mockResolvedValue(true);
  expect(
    await checkReadPositions(
      read,
      identity,
      () => false,
      async () => {},
    ),
  ).toEqual({ stable: true, verified: 2 });
  expect(read).toHaveBeenCalledTimes(3);
  await expect(
    checkReadPositions(
      read,
      identity,
      () => true,
      async () => {},
    ),
  ).rejects.toThrow('teams-marker');
  identity.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(
    checkReadPositions(
      read,
      identity,
      () => false,
      async () => {},
    ),
  ).rejects.toThrow('teams-identity');
});
it('exposes a separate read-only Teams identity check', () => {
  expect(CHECK_SOURCES['teams-identity']).toBeTypeOf('function');
});
it('refuses an unavailable Teams origin before taking an app lease', async () => {
  const session = { origins: () => ({ app: {} }) } as unknown as BrowserSession;
  await expect(checkTeamsSession(session, new AbortController().signal, true)).rejects.toThrow('teams-unavailable');
});
it('uses the held Microsoft lease and rejects a switched Outlook identity before reading Teams', async () => {
  const other = {
    provider: 'microsoft',
    accountKey: 'other',
    label: 'other@example.org',
    tenant: 'tenant',
    microsoftObjectId: 'user',
  };
  const identity = await import('../src/main/browser-session/identity');
  const read = vi
    .spyOn(identity, 'readSignedInIdentity')
    .mockResolvedValue({ kind: 'signed-in', identity: { ...other, provider: 'microsoft' } });
  const lease = vi.fn(async (_key: unknown, run: (page: unknown) => Promise<unknown>) => run({}));
  const session = { origins: () => PROVIDER_ORIGINS.microsoft, withAccountPage: lease } as unknown as BrowserSession;
  const signal = new AbortController().signal;
  try {
    await expect(checkTeamsSession(session, signal, true, undefined, 'held')).rejects.toThrow('teams-wrong-account');
    expect(lease).toHaveBeenCalledWith({ provider: 'microsoft', accountKey: 'held' }, expect.any(Function), signal);
  } finally {
    read.mockRestore();
  }
});
it('refuses an aborted request before taking a lease', async () => {
  const lease = vi.fn();
  const session = { origins: () => PROVIDER_ORIGINS.microsoft, withAccountPage: lease } as unknown as BrowserSession;
  await expect(checkTeamsSession(session, AbortSignal.abort(), true, undefined, 'held')).rejects.toThrow();
  expect(lease).not.toHaveBeenCalled();
});
