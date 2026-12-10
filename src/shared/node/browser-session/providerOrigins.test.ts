import { describe, expect, it } from 'vitest';
import { BROWSER_PROVIDERS } from '../../../shared/web/browserSession';
import { PROVIDER_ORIGINS, appOrigins, type ProviderOriginSet } from './providerOrigins';

/** True when `value` is exactly an https origin: a scheme and a host, with no path, query or fragment. */
const isHttpsOrigin = (value: string): boolean => {
  const url = new URL(value);
  return url.protocol === 'https:' && url.origin === value;
};

describe('PROVIDER_ORIGINS', () => {
  it('has an entry for each provider and no other', () => {
    expect(Object.keys(PROVIDER_ORIGINS).sort()).toEqual([...BROWSER_PROVIDERS].sort());
  });

  it.each(BROWSER_PROVIDERS)('%s has a sign-in origin, at least 1 app origin and its site-data domains', (provider) => {
    const origins: ProviderOriginSet = PROVIDER_ORIGINS[provider];
    expect(isHttpsOrigin(origins.signIn)).toBe(true);
    const apps = Object.values(origins.app);
    expect(apps.length).toBeGreaterThan(0);
    for (const app of apps) expect(isHttpsOrigin(app)).toBe(true);
    expect(origins.siteDataDomains.length).toBeGreaterThan(0);
    // Every sign-in and app host is inside 1 of the provider's site-data domains, so Disconnect removes its data.
    for (const origin of [origins.signIn, ...apps]) {
      const host = new URL(origin).hostname;
      expect(origins.siteDataDomains.some((domain) => host === domain || host.endsWith(`.${domain}`))).toBe(true);
    }
  });

  it('keeps every app alias inside the site-data domains and the old Outlook host as an alias of the mail app', () => {
    for (const provider of BROWSER_PROVIDERS) {
      const origins = PROVIDER_ORIGINS[provider];
      for (const [app, aliases] of Object.entries(origins.appAliases ?? {})) {
        expect(origins.app[app]).toBeDefined();
        for (const alias of aliases) {
          expect(isHttpsOrigin(alias)).toBe(true);
          const host = new URL(alias).hostname;
          expect(origins.siteDataDomains.some((domain) => host === domain || host.endsWith(`.${domain}`))).toBe(true);
        }
      }
    }
    expect(appOrigins(PROVIDER_ORIGINS.microsoft, 'mail')).toEqual([
      'https://outlook.cloud.microsoft',
      'https://outlook.office.com',
    ]);
    expect(appOrigins(PROVIDER_ORIGINS.google, 'mail')).toEqual(['https://mail.google.com']);
    expect(appOrigins(PROVIDER_ORIGINS.google, 'none')).toEqual([]);
  });

  it('gives no 2 providers the same site-data domain', () => {
    const all = BROWSER_PROVIDERS.flatMap((provider) => PROVIDER_ORIGINS[provider].siteDataDomains);
    expect(new Set(all).size).toBe(all.length);
  });

  it('is frozen, so no collector changes a provider host', () => {
    expect(Object.isFrozen(PROVIDER_ORIGINS)).toBe(true);
    for (const provider of BROWSER_PROVIDERS) {
      expect(Object.isFrozen(PROVIDER_ORIGINS[provider])).toBe(true);
      expect(Object.isFrozen(PROVIDER_ORIGINS[provider].app)).toBe(true);
      expect(Object.isFrozen(PROVIDER_ORIGINS[provider].siteDataDomains)).toBe(true);
    }
  });
});
