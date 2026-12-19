/** The Teams account identity checks, shared by the Teams connector and the Teams actions in main. */
import { PROVIDER_ORIGINS } from '../../shared/node/browser-session/providerOrigins';
import type { BrowserAccountKey } from '../../shared/web/browserSession';
import { microsoftAccountKey, microsoftAccountType } from '../../source/accountKeys';
import { z } from 'zod';

const guid = z
  .string()
  .uuid()
  .transform((s) => s.toLowerCase());
const membership = z.tuple([z.object({ userId: guid, tenantId: guid, userType: z.literal('member') })]);

export function isTeamsMembershipUrl(url: URL) {
  return (
    url.origin === PROVIDER_ORIGINS.microsoft.app.teams &&
    /^\/api\/mt\/[a-z0-9-]+\/[a-z0-9-]+\/beta\/users\/tenantsv2\/?$/i.test(url.pathname)
  );
}

export interface OutlookPrincipal {
  accountKey: string;
  address: string;
  tenant: string;
  objectId: string;
}

/** Only a single membership proves the active tenant without a separate organization selector. */
export function teamsMemberIdentity(
  url: string,
  label: string | null,
  value: unknown,
  held: OutlookPrincipal,
): TeamsIdentity | null {
  if (new URL(url).origin !== PROVIDER_ORIGINS.microsoft.app.teams) return null;
  if (label?.trim().toLowerCase() !== 'sign out from ' + held.address.toLowerCase()) return null;
  const parsed = membership.safeParse(value);
  if (!parsed.success) return null;
  const [{ userId, tenantId }] = parsed.data;
  if (userId !== held.objectId || tenantId !== held.tenant || microsoftAccountType(tenantId) !== 'work') return null;
  if (microsoftAccountKey(tenantId, held.address) !== held.accountKey) return null;
  return { url, address: held.address, tenant: tenantId, guest: false };
}

export interface TeamsIdentity {
  url: string;
  address: string;
  tenant: string;
  guest: boolean;
}

/** Call inside a Microsoft lease, once per page or remote effect. Never accept Outlook's address-only fallback here. */
export async function withTeamsIdentity<T>(
  held: BrowserAccountKey,
  readActive: () => Promise<TeamsIdentity | null>,
  current: () => boolean,
  run: () => Promise<T>,
): Promise<T> {
  async function verify() {
    if (!current() || held.provider !== 'microsoft') throw new Error('teams-stale-account');
    const active = await readActive();
    if (
      !active ||
      active.guest !== false ||
      new URL(active.url).origin !== PROVIDER_ORIGINS.microsoft.app.teams ||
      microsoftAccountType(active.tenant) !== 'work' ||
      microsoftAccountKey(active.tenant, active.address) !== held.accountKey ||
      !current()
    ) {
      throw new Error('teams-unverified-account');
    }
  }
  await verify();
  if (!current()) throw new Error('teams-stale-account');
  const result = await run();
  await verify();
  if (!current()) throw new Error('teams-stale-account');
  return result;
}
