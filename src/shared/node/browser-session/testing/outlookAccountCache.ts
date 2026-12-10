/**
 * The sign-in cache of the Outlook web app in fixture pages (add-browser-session-sources D3, D10). The real page
 * (`outlook.cloud.microsoft`, seen 2026-12-06) names the signed-in account only in the cache of its sign-in library
 * (MSAL): `msal.3.account.keys` lists the keys of the account entries, and each entry holds the address (`username`)
 * and the tenant (`realm`). The fixture writes the same key names and entry fields, with fixture values only.
 */

export interface OutlookCacheAccount {
  email: string;
  name?: string;
  /** The tenant id. Null or absent: the entry has no `realm`. */
  tenant?: string | null;
}

/** The inline script that replaces the page's sign-in account cache with `account`. */
export function outlookAccountCacheScript(account: OutlookCacheAccount): string {
  const local = '00000000-0000-0000-0000-000000000001';
  const realm = account.tenant ?? '';
  const homeAccountId = realm ? `${local}.${realm}` : local;
  const key = `msal.3|${homeAccountId}|login.windows.net|${realm}`;
  const entry = {
    homeAccountId,
    environment: 'login.windows.net',
    ...(realm ? { realm } : {}),
    localAccountId: local,
    username: account.email,
    authorityType: 'MSSTS',
    name: account.name ?? 'User',
    tenantProfiles: [],
  };
  // `<` is escaped, so a value cannot end the script element.
  const json = (value: unknown): string => JSON.stringify(value).replace(/</g, '\\u003c');
  return [
    "for (const name of Object.keys(localStorage)) if (name.startsWith('msal.')) localStorage.removeItem(name);",
    `localStorage.setItem('msal.3.account.keys', ${json(JSON.stringify([key]))});`,
    `localStorage.setItem(${json(key)}, ${json(JSON.stringify(entry))});`,
  ].join('\n');
}
