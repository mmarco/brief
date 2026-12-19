import { z } from 'zod';
import type { Page } from '../../../shared/node/browser-session/attach';
import { PROVIDER_ORIGINS, type ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins';
import type { OutlookPrincipal } from '../../../connectors/teams/identity';
import { microsoftAccountKey, microsoftAccountType } from '../../../source/accountKeys';
import { readSignedInIdentity } from '../../browser-session/identity';
import type { MicrosoftBrowserPort } from './browserOutlook';
import type { TeamsActionPort } from './teamsActions';

// Only compare identities within the same lease. Outlook's address-only fallback is never sufficient.
export async function outlookForTeams(
  page: Page,
  origins: ProviderOriginSet,
  accountKey: string,
  signal: AbortSignal,
): Promise<OutlookPrincipal> {
  signal.throwIfAborted();
  const expected = PROVIDER_ORIGINS.microsoft;
  if (
    !origins.app.teams ||
    origins.app.teams !== expected.app.teams ||
    Object.entries(expected.app).some(([app, url]) => origins.app[app] !== url)
  )
    throw Error('teams-unverified-account');
  const outlook = await readSignedInIdentity(page, 'microsoft', origins, { compareMicrosoftObject: true });
  signal.throwIfAborted();
  if (outlook.kind !== 'signed-in') throw Error('teams-unverified-account');
  const { accountKey: key, label: address, tenant, microsoftObjectId: objectId } = outlook.identity;
  if (
    !tenant ||
    !objectId ||
    !z.string().uuid().safeParse(tenant).success ||
    !z.string().uuid().safeParse(objectId).success ||
    key !== accountKey ||
    microsoftAccountType(tenant) !== 'work' ||
    microsoftAccountKey(tenant, address) !== accountKey
  )
    throw Error('teams-unverified-account');
  return { accountKey, address, tenant, objectId };
}

type Port = Omit<TeamsActionPort, 'journal'>;
type Open = (options: {
  page: Page;
  principal: OutlookPrincipal;
  signal: AbortSignal;
  accountKey: string;
  current: () => boolean;
  now: () => number;
}) => Promise<{ port: Port; close(): Promise<void> }>;
export async function withTeamsActionPage<T>(
  browser: Pick<MicrosoftBrowserPort, 'withAccountPage'>,
  accountKey: string,
  current: () => boolean,
  run: (port: Port) => Promise<T>,
  open: Open,
  feature: 'teams.send' | 'teams.edit' | 'teams.delete' = 'teams.send',
) {
  const signal = AbortSignal.timeout(120_000);
  return browser.withAccountPage(
    accountKey,
    async (page, origins) => {
      const valid = () => !signal.aborted && current();
      if (!valid()) throw Error('teams-account-unavailable');
      const principal = await outlookForTeams(page, origins, accountKey, signal);
      if (!valid()) throw Error('teams-account-unavailable');
      const session = await open({ page, principal, signal, accountKey, current: valid, now: Date.now });
      try {
        if (!valid() || session.port.accountKey !== accountKey) throw Error('teams-account-unavailable');
        return await run(session.port);
      } finally {
        // A cleanup failure must not turn a settled send into a retryable request.
        await session.close().catch(() => undefined);
      }
    },
    signal,
    feature,
  );
}
