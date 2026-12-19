/**
 * Every signed-in identity of a provider in the Brief-owned profile (add-browser-session-sources D2, D3, D17). Brief
 * reads them in a hidden page after a visible session ended, and before it opens, to see which identity the user signed
 * in. Like `readSignedInIdentity`, it reads app pages only, never a sign-in field, and returns identities only.
 *
 * - Google: 1 identity for each `/mail/u/<n>/` page, in Google's own order, until a page shows no new signed-in
 *   identity (multi-account sign-in).
 * - Slack: the workspace that the client page names, then every other workspace that the client holds.
 * - Microsoft, WhatsApp and Apple: the identity that the app page names.
 */
import type { Page } from 'playwright-core';
import type { BrowserProvider } from '../../shared/web/browserSession';
import type { ProviderOriginSet } from '../../shared/node/browser-session/providerOrigins';
import { slackAccountKey } from '../../db/slack/slackAccounts';
import { identityOrigin, readSignedInIdentity, type SignedInIdentity } from './identity';

export interface SignedInIdentitiesOptions {
  /** The most Google accounts to read. */
  max?: number;
  /** How long one identity read of a loaded app page waits for its signals. */
  timeoutMs?: number;
}

/** Google's limit of signed-in accounts in 1 profile is 10. */
const MAX_GOOGLE_ACCOUNTS = 10;

/** Runs inside the page: the workspace, user and name of every Slack workspace that the client holds. */
function slackTeamsInPage(): Array<{ team: string; user: string; name: string | null }> | null {
  const g = globalThis as unknown as { localStorage: { getItem(key: string): string | null } };
  try {
    const config = JSON.parse(g.localStorage.getItem('localConfig_v2') ?? 'null') as { teams?: unknown } | null;
    const teams = config?.teams;
    if (!teams || typeof teams !== 'object') return null;
    return Object.entries(teams as Record<string, { id?: unknown; user_id?: unknown; name?: unknown }>).flatMap(
      ([id, team]) =>
        typeof team?.user_id === 'string'
          ? [
              {
                team: typeof team.id === 'string' ? team.id : id,
                user: team.user_id,
                name: typeof team.name === 'string' ? team.name : null,
              },
            ]
          : [],
    );
  } catch {
    return null;
  }
}

export async function readSignedInIdentities(
  page: Page,
  provider: BrowserProvider,
  origins: ProviderOriginSet,
  o: SignedInIdentitiesOptions = {},
): Promise<SignedInIdentity[]> {
  return (await readSignedInIdentityList(page, provider, origins, o)).identities;
}

/** A partial list can serve the current request, but cannot describe the profile for a later request. */
export async function readSignedInIdentityList(
  page: Page,
  provider: BrowserProvider,
  origins: ProviderOriginSet,
  o: SignedInIdentitiesOptions = {},
): Promise<{ identities: SignedInIdentity[]; complete: boolean }> {
  const options = o.timeoutMs !== undefined ? { timeoutMs: o.timeoutMs } : {};
  const identities: SignedInIdentity[] = [];
  let complete = true;
  if (provider === 'google') {
    const max = o.max ?? MAX_GOOGLE_ACCOUNTS;
    for (let index = 0; index < max; index++) {
      await page
        .goto(`${identityOrigin('google', origins)}/mail/u/${index}/`, { waitUntil: 'domcontentloaded' })
        .catch(() => {
          complete = false;
        });
      const read = await readSignedInIdentity(page, 'google', origins, { ...options, navigate: false });
      if (read.kind === 'needs-update') complete = false;
      // A number past the last account shows the sign-in page or an account that is already in the list.
      if (read.kind !== 'signed-in' || identities.some((i) => i.accountKey === read.identity.accountKey)) break;
      identities.push(read.identity);
    }
    return { identities, complete };
  }
  const read = await readSignedInIdentity(page, provider, origins, options);
  if (read.kind !== 'signed-in') return { identities, complete: read.kind === 'signed-out' };
  identities.push(read.identity);
  if (provider !== 'slack') return { identities, complete };
  const teams = await page.evaluate(slackTeamsInPage).catch(() => null);
  if (!teams) return { identities, complete: false };
  for (const team of teams) {
    let key: string;
    try {
      key = slackAccountKey(team.team, team.user);
    } catch {
      complete = false;
      continue;
    }
    if (!identities.some((i) => i.accountKey === key))
      identities.push({ provider, accountKey: key, label: team.name ?? team.team, tenant: null });
  }
  return { identities, complete };
}

/** The identities of `after` that `before` does not have: the ones that the user signed in. */
export function newIdentities(
  before: readonly SignedInIdentity[],
  after: readonly SignedInIdentity[],
): SignedInIdentity[] {
  return after.filter((identity) => !before.some((held) => held.accountKey === identity.accountKey));
}

/**
 * The identity of a Connect among the new ones: the account that Google added last (its highest `/u/<n>/`), or the
 * identity that the app page of any other provider names first.
 */
export function signedInLast(provider: BrowserProvider, added: readonly SignedInIdentity[]): SignedInIdentity | null {
  return (provider === 'google' ? added.at(-1) : added[0]) ?? null;
}
