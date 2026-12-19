import { expect, it, vi } from 'vitest';
import { PROVIDER_ORIGINS } from '../../../shared/node/browser-session/providerOrigins';
import type { Page } from '../../../shared/node/browser-session/attach';
import { outlookForTeams, withTeamsActionPage } from './teamsBrowser';
import { readSignedInIdentity } from '../../browser-session/identity';
import type { MicrosoftBrowserPort } from './browserOutlook';
vi.mock('../../browser-session/identity', () => ({ readSignedInIdentity: vi.fn() }));
const tenant = '72f988bf-86f1-41af-91ab-2d7cd011db47';
const key = tenant + ':ada@example.org';
const identity = {
  accountKey: key,
  label: 'ada@example.org',
  tenant,
  microsoftObjectId: '00000000-0000-4000-8000-0000000000a1',
  provider: 'microsoft' as const,
};
const page = {} as Page;
const origins = PROVIDER_ORIGINS.microsoft;
it('rechecks Outlook object membership and refuses production origin substitution', async () => {
  const probe = vi.mocked(readSignedInIdentity);
  const signal = new AbortController().signal;
  await expect(
    outlookForTeams(page, { ...origins, app: { ...origins.app, teams: 'https://example.invalid' } }, key, signal),
  ).rejects.toThrow('teams-unverified-account');
  expect(probe).not.toHaveBeenCalled();
  for (const record of [
    { ...identity, accountKey: 'different' },
    { ...identity, microsoftObjectId: '' },
    { ...identity, tenant: 'wrong' },
  ]) {
    probe.mockResolvedValueOnce({ kind: 'signed-in', identity: record } as Awaited<
      ReturnType<typeof readSignedInIdentity>
    >);
    await expect(outlookForTeams(page, origins, key, signal)).rejects.toThrow('teams-unverified-account');
  }
});
it('closes native evidence inside the account lease on both success and interrupted dispatch', async () => {
  for (const fail of [false, true]) {
    vi.mocked(readSignedInIdentity).mockResolvedValueOnce({ kind: 'signed-in', identity } as Awaited<
      ReturnType<typeof readSignedInIdentity>
    >);
    const events: string[] = [];
    const browser: Pick<MicrosoftBrowserPort, 'withAccountPage'> = {
      withAccountPage: async (account, run) => {
        expect(account).toEqual(key);
        try {
          return await run(page, origins);
        } finally {
          events.push('released');
        }
      },
    };
    const run = withTeamsActionPage(
      browser,
      key,
      () => true,
      async (port) => {
        expect(port.accountKey).toBe(key);
        events.push('dispatch');
        if (fail) throw Error('interrupted');
        return 'confirmed' as const;
      },
      async ({ principal }) => {
        expect(principal.objectId).toBe(identity.microsoftObjectId);
        return {
          port: { accountKey: key } as Omit<import('./teamsActions').TeamsActionPort, 'journal'>,
          close: async () => {
            events.push('closed');
          },
        };
      },
    );
    if (fail) await expect(run).rejects.toThrow('interrupted');
    else await expect(run).resolves.toBe('confirmed');
    expect(events).toEqual(['dispatch', 'closed', 'released']);
  }
});
