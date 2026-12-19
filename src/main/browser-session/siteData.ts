/**
 * The removal of a provider's site data from the one shared profile (add-browser-session-sources D11). Site data
 * means the cookies and site storage of the provider's sites (`ProviderOriginSet.siteDataDomains`). The removal is
 * journaled first, so a stop before it completes leaves a row that the next browser session replays before it grants
 * any lease of that provider. The removal runs through DevTools inside Chrome and sends no request to a provider.
 */
import type { Page } from 'playwright-core';
import type { Db } from '../../db/index';
import { writeSignedInRecord } from '../../db/browser/browserSignedInRecords';
import {
  completeSiteDataRemoval,
  pendingSiteDataRemovals,
  requestSiteDataRemoval,
} from '../../db/browser/browserSiteDataRemovals';
import type { BrowserProvider } from '../../shared/web/browserSession';
import type { ProviderOriginSet } from '../../shared/node/browser-session/providerOrigins';

/** The durable journal of removals. */
export interface SiteDataJournal {
  request(provider: BrowserProvider, at: number): void;
  pending(): BrowserProvider[];
  complete(provider: BrowserProvider): void;
}

export function dbSiteDataJournal(db: () => Db, now = Date.now): SiteDataJournal {
  return {
    request: (provider, at) => requestSiteDataRemoval(db(), provider, at),
    pending: () => pendingSiteDataRemovals(db()).map((row) => row.provider),
    complete: (provider) => {
      const open = db();
      open.transaction(() => {
        completeSiteDataRemoval(open, provider);
        writeSignedInRecord(open, provider, [], now());
      })();
    },
  };
}

/** The pages of the profile that the removal can close and use. An `AttachedBrowser` satisfies it. */
export interface SiteDataBrowser {
  pages(): Promise<Array<{ page: Page }>>;
  newPage(): Promise<{ page: Page }>;
}

export interface SiteDataDeps {
  journal: SiteDataJournal;
  now(): number;
  origins(provider: BrowserProvider): ProviderOriginSet;
  /** Runs `run` with the running Chrome while no page lease is held. */
  withBrowser<T>(run: (browser: SiteDataBrowser) => Promise<T>): Promise<T>;
}

/** True when `host` is `domain` or a subdomain of it. */
function inDomains(host: string, domains: readonly string[]): boolean {
  const name = host.replace(/^\./, '').toLowerCase();
  return domains.some((domain) => name === domain || name.endsWith(`.${domain}`));
}

function hostOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.hostname : null;
  } catch {
    return null;
  }
}

function originOf(url: string): string | null {
  try {
    const { origin } = new URL(url);
    return origin === 'null' ? null : origin;
  } catch {
    return null;
  }
}

/**
 * Chrome Settings lists origins with stored data, including sites without a current tab.
 * Only matching origin names leave the Settings page. Cookie records are never requested.
 */
async function storedProviderOrigins(page: Page, domains: string[]): Promise<string[]> {
  await page.goto('chrome://settings/content/all');
  // Chrome owns this module. Keep its import out of the Node build.
  const module = await page.evaluateHandle("import('chrome://resources/js/cr.js')");
  return module.evaluate(async (chromeModule, domains) => {
    type SiteGroup = { origins: { origin: string }[] };
    const ui = chromeModule as {
      addWebUiListener(event: string, callback: (groups: SiteGroup[]) => void): unknown;
      removeWebUiListener(listener: unknown): void;
      sendWithPromise(message: string): Promise<unknown>;
    };
    const groups = await new Promise<SiteGroup[]>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Chrome site inventory timed out')), 15_000);
      const listener = ui.addWebUiListener('onStorageListFetched', (sites) => {
        clearTimeout(timer);
        ui.removeWebUiListener(listener);
        resolve(sites);
      });
      void ui.sendWithPromise('getAllSites').catch(reject);
    });
    const origins: string[] = [];
    for (const group of groups) {
      for (const site of group.origins) {
        const url = new URL(site.origin);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
        if (domains.some((domain) => url.hostname === domain || url.hostname.endsWith('.' + domain))) {
          origins.push(url.origin);
        }
      }
    }
    return origins;
  }, domains);
}

export async function clearProviderSiteData(browser: SiteDataBrowser, origins: ProviderOriginSet): Promise<void> {
  const domains = origins.siteDataDomains.map((domain) => domain.toLowerCase());
  const storageOrigins = new Set<string>(
    [origins.signIn, ...Object.values(origins.app)].map(originOf).filter((o): o is string => o !== null),
  );
  for (const domain of domains) for (const scheme of ['https', 'http']) storageOrigins.add(`${scheme}://${domain}`);

  for (const { page } of await browser.pages()) {
    const host = hostOf(page.url());
    if (!host || !inDomains(host, domains)) continue;
    const origin = originOf(page.url());
    if (origin) storageOrigins.add(origin);
    await page.close().catch(() => undefined);
  }

  const { page } = await browser.newPage();
  try {
    for (const origin of await storedProviderOrigins(page, domains)) storageOrigins.add(origin);
    const cdp = await page.context().newCDPSession(page);
    try {
      for (const origin of storageOrigins)
        await cdp.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
    } finally {
      await cdp.detach().catch(() => undefined);
    }
  } finally {
    await page.close().catch(() => undefined);
  }
}

/** Journals the removal, removes the provider's site data, then completes the journal row. */
export async function removeProviderSiteData(provider: BrowserProvider, deps: SiteDataDeps): Promise<void> {
  deps.journal.request(provider, deps.now());
  await deps.withBrowser((browser) => clearProviderSiteData(browser, deps.origins(provider)));
  deps.journal.complete(provider);
}

/** Completes every journaled removal. The browser session runs it at its start, before it grants a lease of that provider. */
export async function replayPendingSiteDataRemovals(deps: SiteDataDeps): Promise<void> {
  for (const provider of deps.journal.pending()) {
    await deps.withBrowser((browser) => clearProviderSiteData(browser, deps.origins(provider)));
    deps.journal.complete(provider);
  }
}
