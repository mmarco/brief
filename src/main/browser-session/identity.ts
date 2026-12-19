/**
 * The signed-in identity of a provider, read from its own web app (add-browser-session-sources D3). Brief reads the
 * page after the user signed in, and never a sign-in field. A probe runs inside the page and returns only the
 * identity: an address, a team and user id, a number or a tenant id. No cookie, token or storage value leaves the page.
 *
 * Each provider's signals are the ones its web app showed in the spike. The fixture pages reproduce them, and the
 * proving tasks of group 15 confirm them on real accounts. A page that loads but has none of the signals in time is a
 * changed web app: `needs-update`.
 *
 * Apple: the iCloud page shows no element that names the account (real signed-in account, 2026-12-06). On each load the
 * app calls its own session check, `POST <setup>/setup/ws/1/validate` with its cookies and no body. Its answer names
 * the Apple Account (`dsInfo.appleId`, `dsInfo.appleIdEntries`) and lists the services (`webservices`). The read makes
 * the same call from the app's page, at the address that the app used when the page recorded it (`appleValidateInPage`),
 * and only the identity fields leave the page. A signed-out session answers 401 or 421. Another answer form is
 * `needs-update`.
 *
 * `accountKey` has the form of the provider's account table today: the Google address (`googleAccountKey`),
 * `<tenant>:<address>` for Microsoft (`microsoftAccountKey`), `slack:<team>:<user>` (`slackAccountKey`) and
 * `whatsapp:<E.164>` (`whatsappAccountKey`). Apple has no such table yet: its key is the Apple Account address,
 * trimmed and lower case, as for Google.
 */
import type { Page } from 'playwright-core';
import type { BrowserProvider } from '../../shared/web/browserSession';
import { appOrigins, type ProviderOriginSet } from '../../shared/node/browser-session/providerOrigins';
import { googleAccountKey, microsoftAccountKey } from '../../source/accountKeys';
import { slackAccountKey } from '../../db/slack/slackAccounts';
import { whatsappAccountKey } from '../../db/whatsapp/whatsappAccounts';
import { z } from 'zod';
import { parseShape } from '../../shared/node/browser-session/shape';

export interface SignedInIdentity {
  /** Only for an explicit, local Microsoft identity comparison. Never persist this value. */
  microsoftObjectId?: string;
  provider: BrowserProvider;
  accountKey: string;
  label: string;
  tenant: string | null;
}

export type IdentityRead =
  { kind: 'signed-in'; identity: SignedInIdentity } | { kind: 'signed-out' } | { kind: 'needs-update' };

/** The app page whose signals name the account, for each provider. */
export const IDENTITY_PAGES: Readonly<Record<BrowserProvider, { app: string; path: string }>> = {
  google: { app: 'mail', path: '/mail/u/0/' },
  microsoft: { app: 'mail', path: '/mail/' },
  slack: { app: 'client', path: '/client' },
  whatsapp: { app: 'web', path: '/' },
  apple: { app: 'icloud', path: '/' },
};

/** The app origin of the identity page. */
export function identityOrigin(provider: BrowserProvider, origins: ProviderOriginSet): string {
  const origin = origins.app[IDENTITY_PAGES[provider].app];
  if (!origin) throw new Error(`the ${provider} origins have no ${IDENTITY_PAGES[provider].app} app`);
  return origin;
}

/** The address of the identity page. */
export function identityUrl(provider: BrowserProvider, origins: ProviderOriginSet): string {
  return `${identityOrigin(provider, origins)}${IDENTITY_PAGES[provider].path}`;
}

type ProbeResult =
  | { kind: 'signed-out' }
  | {
      kind: 'raw';
      email?: string | null;
      microsoftObjectId?: string;
      tenant?: string | null;
      team?: string;
      user?: string;
      name?: string | null;
      number?: string;
    }
  | null;

interface ProbeArgs {
  compareMicrosoftObject?: boolean;
  provider: BrowserProvider;
  signInOrigin: string;
  /** The identity app's origin and its aliases. */
  appOrigins: string[];
}

/** Runs inside the page. It must not use a name from outside its body. */
function probeInPage(args: ProbeArgs): ProbeResult {
  type El = { textContent: string | null; getAttribute(name: string): string | null };
  const g = globalThis as unknown as {
    location: { origin: string; pathname: string };
    document: { querySelector(selector: string): El | null };
    localStorage: { length: number; key(index: number): string | null; getItem(key: string): string | null };
  };
  const onApp = args.appOrigins.includes(g.location.origin);
  if (!onApp && g.location.origin === args.signInOrigin) return { kind: 'signed-out' };
  if (!onApp) return null;
  const attr = (selector: string, name: string): string | null =>
    g.document.querySelector(selector)?.getAttribute(name) ?? null;
  const email = (value: string | null): string | null =>
    /[^\s()<>@]+@[^\s()<>@]+\.[^\s()<>@]+/.exec(value ?? '')?.[0] ?? null;
  const json = (key: string): unknown => {
    try {
      return JSON.parse(g.localStorage.getItem(key) ?? 'null') as unknown;
    } catch {
      return null;
    }
  };
  switch (args.provider) {
    case 'google': {
      const found = email(attr('a[aria-label^="Google Account:"]', 'aria-label'));
      return found ? { kind: 'raw', email: found } : null;
    }
    case 'microsoft': {
      // Outlook's sign-in library (MSAL) lists its accounts in `msal.3.account.keys`. Each entry names the address
      // (`username`) and the tenant (`realm`). With several accounts, the active-account filter names the page's own.
      type MsalAccount = { homeAccountId?: unknown; localAccountId?: unknown; realm?: unknown; username?: unknown };
      const keys = json('msal.3.account.keys');
      if (!Array.isArray(keys)) return null;
      const accounts = keys.flatMap((key): MsalAccount[] => {
        const entry = typeof key === 'string' ? (json(key) as MsalAccount | null) : null;
        return entry && typeof entry === 'object' && email(String(entry.username ?? '')) ? [entry] : [];
      });
      let active: MsalAccount | undefined = accounts.length === 1 ? accounts[0] : undefined;
      for (let i = 0; i < g.localStorage.length && accounts.length > 1 && !active; i++) {
        const key = g.localStorage.key(i) ?? '';
        if (!/^msal\.[^|]+\.active-account-filters$/.test(key)) continue;
        const filter = json(key) as { homeAccountId?: unknown; localAccountId?: unknown } | null;
        if (typeof filter?.homeAccountId !== 'string') continue;
        const matches = accounts.filter(
          (a) =>
            a.homeAccountId === filter.homeAccountId &&
            (typeof filter.localAccountId !== 'string' || a.localAccountId === filter.localAccountId),
        );
        if (matches.length === 1) active = matches[0];
      }
      if (!active) return null;
      const tenant = typeof active.realm === 'string' && /^[0-9a-f-]{36}$/i.test(active.realm) ? active.realm : null;
      const localId = active.localAccountId;
      return {
        kind: 'raw',
        email: email(String(active.username)),
        tenant,
        ...(args.compareMicrosoftObject &&
        tenant &&
        typeof localId === 'string' &&
        /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(localId)
          ? { microsoftObjectId: localId.toLowerCase() }
          : {}),
      };
    }
    case 'slack': {
      const config = json('localConfig_v2') as { lastActiveTeamId?: unknown; teams?: unknown } | null;
      const teams = config?.teams;
      if (!teams || typeof teams !== 'object') return null;
      const fromPath = /\/client\/(T[A-Z0-9]+)/.exec(g.location.pathname)?.[1];
      const id = fromPath ?? (typeof config.lastActiveTeamId === 'string' ? config.lastActiveTeamId : null);
      const team = id ? (teams as Record<string, { id?: unknown; user_id?: unknown; name?: unknown }>)[id] : undefined;
      if (!team || typeof team.user_id !== 'string' || !id) return null;
      return {
        kind: 'raw',
        team: typeof team.id === 'string' ? team.id : id,
        user: team.user_id,
        name: typeof team.name === 'string' ? team.name : null,
      };
    }
    case 'whatsapp': {
      if (g.document.querySelector('canvas[aria-label*="QR"], [data-ref]')) return { kind: 'signed-out' };
      if (!g.document.querySelector('#pane-side')) return null;
      const wid = json('last-wid-md') ?? json('last-wid');
      const digits = typeof wid === 'string' ? /^(\d{6,16})[:@]/.exec(wid)?.[1] : undefined;
      return digits ? { kind: 'raw', number: `+${digits}` } : null;
    }
    case 'apple':
      // The page shows no signal: the identity comes from the app's session check (`readAppleIdentity`).
      return null;
  }
}

/** The iCloud session check's path (`POST`, cookies, no body). */
export const APPLE_VALIDATE_PATH = '/setup/ws/1/validate';
/** The statuses of the session check for a signed-out session. */
const APPLE_SIGNED_OUT = [401, 421];

/** What `appleValidateInPage` returns: the status and the identity fields of the answer only. */
type AppleValidateAnswer = {
  status: number;
  dsInfo: unknown;
  /** Whether the answer lists the services as an object. */
  webservices: boolean;
} | null;

/**
 * Runs inside the page: the app's own session check. It reuses the address of the app's own call from the page's
 * resource list (its query included), else `<setup>/setup/ws/1/validate`. Only `dsInfo.appleId` and the type, primary
 * flag and value of each `dsInfo.appleIdEntries` entry leave the page. It must not use a name from outside its body.
 */
async function appleValidateInPage(args: { setupOrigin: string; path: string }): Promise<AppleValidateAnswer> {
  const g = globalThis as unknown as {
    fetch(url: string, init: object): Promise<{ status: number; json(): Promise<unknown> }>;
    performance: { getEntriesByType(type: string): Array<{ name: string }> };
  };
  let url = `${args.setupOrigin}${args.path}`;
  try {
    const seen = g.performance
      .getEntriesByType('resource')
      .map((entry) => entry.name)
      .filter((name) => name.startsWith(url));
    if (seen.length > 0) url = seen[seen.length - 1]!;
  } catch {
    // No resource list: the plain address.
  }
  try {
    const response = await g.fetch(url, { method: 'POST', credentials: 'include' });
    let json: unknown = null;
    try {
      json = await response.json();
    } catch {
      json = null;
    }
    const body = json !== null && typeof json === 'object' ? (json as Record<string, unknown>) : null;
    const info = body?.dsInfo;
    const entries =
      info && typeof info === 'object' ? (info as { appleIdEntries?: unknown }).appleIdEntries : undefined;
    return {
      status: response.status,
      dsInfo:
        info && typeof info === 'object'
          ? {
              appleId: (info as { appleId?: unknown }).appleId,
              appleIdEntries: Array.isArray(entries)
                ? entries.map((e: unknown) =>
                    e && typeof e === 'object'
                      ? {
                          isPrimary: (e as { isPrimary?: unknown }).isPrimary,
                          type: (e as { type?: unknown }).type,
                          value: (e as { value?: unknown }).value,
                        }
                      : null,
                  )
                : entries,
            }
          : null,
      webservices: !!body && typeof body.webservices === 'object' && body.webservices !== null,
    };
  } catch {
    return null;
  }
}

const appleEntry = z.object({
  isPrimary: z.boolean().optional(),
  type: z.string().max(64).optional(),
  value: z.string().max(320).optional(),
});
/** The form of a signed-in session check's answer that the read relies on (real account, 2026-12-06). */
const appleValidateShape = z.object({
  dsInfo: z.object({
    appleId: z.string().min(3).max(320),
    appleIdEntries: z.array(appleEntry.nullable()).max(50).optional(),
  }),
  webservices: z.literal(true),
});

/**
 * The Apple identity of a session check's answer: `signed-out` for 401 or 421, the address of `dsInfo` for a
 * signed-in answer of the known form, `needs-update` for another form, and null for no answer yet (a retry).
 */
function appleIdentityOf(answer: AppleValidateAnswer): IdentityRead | null {
  if (answer === null || answer.status === 0 || answer.status === 408 || answer.status >= 500) return null;
  if (APPLE_SIGNED_OUT.includes(answer.status)) return { kind: 'signed-out' };
  if (answer.status !== 200) return { kind: 'needs-update' };
  let parsed: z.infer<typeof appleValidateShape>;
  try {
    parsed = parseShape(
      appleValidateShape,
      { dsInfo: answer.dsInfo, webservices: answer.webservices },
      'apple.validate',
    );
  } catch {
    return { kind: 'needs-update' };
  }
  // The primary address entry, else the Apple ID itself.
  const primary = parsed.dsInfo.appleIdEntries?.find((e) => e?.isPrimary === true && e.value?.includes('@'))?.value;
  const identity = identityOf('apple', { kind: 'raw', email: primary ?? parsed.dsInfo.appleId });
  return identity ? { kind: 'signed-in', identity } : { kind: 'needs-update' };
}

/** The identity of a raw probe result, or null when its values do not make a valid account key. */
function identityOf(provider: BrowserProvider, raw: Extract<ProbeResult, { kind: 'raw' }>) {
  try {
    switch (provider) {
      case 'google': {
        const key = googleAccountKey(raw.email ?? '');
        return { provider, accountKey: key, label: key, tenant: null };
      }
      case 'microsoft': {
        if (!raw.tenant) {
          // Recorded fallback (owner decision): a page that shows no tenant identifies the account by its address alone.
          const address = googleAccountKey(raw.email ?? '');
          return { provider, accountKey: address, label: address, tenant: null };
        }
        const key = microsoftAccountKey(raw.tenant, raw.email ?? '');
        return {
          provider,
          accountKey: key,
          label: key.slice(key.indexOf(':') + 1),
          tenant: raw.tenant.toLowerCase(),
          ...(raw.microsoftObjectId ? { microsoftObjectId: raw.microsoftObjectId } : {}),
        };
      }
      case 'slack': {
        const key = slackAccountKey(raw.team ?? '', raw.user ?? '');
        return { provider, accountKey: key, label: raw.name ?? raw.team ?? key, tenant: null };
      }
      case 'whatsapp': {
        const key = whatsappAccountKey(raw.number ?? '');
        return { provider, accountKey: key, label: raw.number ?? key, tenant: null };
      }
      case 'apple': {
        const key = googleAccountKey(raw.email ?? '');
        return { provider, accountKey: key, label: key, tenant: null };
      }
    }
  } catch {
    return null;
  }
}

export interface IdentityReadOptions {
  compareMicrosoftObject?: boolean;
  /** How long a loaded page may show no signal before it counts as changed. */
  timeoutMs?: number;
  /** Go to the identity page when the page is not on its app origin. Default true. */
  navigate?: boolean;
}

const POLL_MS = 200;
/** How long a Microsoft page that shows an address may show no tenant before the address alone identifies it. */
const TENANT_GRACE_MS = 3_000;

/**
 * Reads the signed-in identity of `provider` from `page`. It goes to the provider's identity page first when the page
 * is elsewhere, then polls the page's signals until one names the account or the provider's signed-out state, or
 * until `timeoutMs` (`needs-update`).
 */
export async function readSignedInIdentity(
  page: Page,
  provider: BrowserProvider,
  origins: ProviderOriginSet,
  options: IdentityReadOptions = {},
): Promise<IdentityRead> {
  // The identity app's origin and the origins that its address can redirect through (`appAliases`).
  const accepted = [
    identityOrigin(provider, origins),
    ...appOrigins(origins, IDENTITY_PAGES[provider].app).slice(1),
  ].map((origin) => new URL(origin).origin);
  const signInOrigin = new URL(origins.signIn).origin;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const onApp = (): boolean => {
    try {
      return accepted.includes(new URL(page.url()).origin);
    } catch {
      return false;
    }
  };
  if (options.navigate !== false && !onApp())
    await page.goto(identityUrl(provider, origins), { waitUntil: 'domcontentloaded' }).catch(() => undefined);

  const args: ProbeArgs = {
    provider,
    signInOrigin,
    appOrigins: accepted,
    compareMicrosoftObject: options.compareMicrosoftObject === true,
  };
  const started = Date.now();
  const deadline = started + timeoutMs;
  if (provider === 'apple') return readAppleIdentity(page, origins, onApp, deadline);
  /** A Microsoft identity without a tenant: used only after the grace time, as the page can set the tenant later. */
  let tenantless: SignedInIdentity | null = null;
  for (;;) {
    const result = await page.evaluate(probeInPage, args).catch(() => null);
    if (result?.kind === 'signed-out') return { kind: 'signed-out' };
    if (result?.kind === 'raw') {
      const identity = identityOf(provider, result);
      if (identity && (provider !== 'microsoft' || identity.tenant !== null)) return { kind: 'signed-in', identity };
      tenantless = identity ?? tenantless;
      if (tenantless && Date.now() - started >= Math.min(TENANT_GRACE_MS, timeoutMs))
        return { kind: 'signed-in', identity: tenantless };
    }
    if (Date.now() >= deadline) break;
    await page.waitForTimeout(POLL_MS).catch(() => undefined);
    if (page.isClosed()) break;
  }
  return tenantless ? { kind: 'signed-in', identity: tenantless } : { kind: 'needs-update' };
}

/** The Apple identity from the app's session check, made from the app's page; retried until `deadline`. */
async function readAppleIdentity(
  page: Page,
  origins: ProviderOriginSet,
  onApp: () => boolean,
  deadline: number,
): Promise<IdentityRead> {
  const setup = origins.app.setup;
  if (!setup) throw new Error('the apple origins have no setup app');
  const args = { setupOrigin: new URL(setup).origin, path: APPLE_VALIDATE_PATH };
  for (;;) {
    // The call needs the app's page: its origin is the one that the session check allows.
    const read = onApp() ? appleIdentityOf(await page.evaluate(appleValidateInPage, args).catch(() => null)) : null;
    if (read) return read;
    if (Date.now() >= deadline) break;
    await page.waitForTimeout(POLL_MS * 5).catch(() => undefined);
    if (page.isClosed()) break;
  }
  return { kind: 'needs-update' };
}
