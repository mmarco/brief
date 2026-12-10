import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BrowserProvider } from '../../shared/web/browserSession';
import { attachBrowser, type AttachedBrowser } from '../../shared/node/browser-session/attach';
import { startTestChromium, type TestChromium } from '../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../../shared/node/browser-session/testing/fixturePageServer';
import { readSignedInIdentity, type IdentityRead } from './identity';

const PAGES = join(__dirname, '..', '..', 'shared', 'node', 'browser-session', 'testing', 'pages', 'identity');
type Variant = 'signed-in' | 'signed-out' | 'changed' | 'no-tenant' | 'two-accounts';
const variant = new Map<BrowserProvider, Variant>();

let server: FixturePageServer;
let chromium: TestChromium;
let profileDir: string;
let browser: AttachedBrowser;
beforeAll(async () => {
  server = await startFixturePageServer(PAGES, {
    route: ({ provider, app, headers }) => {
      if (!provider) return undefined;
      if (app === 'signin') return { type: 'text/html; charset=utf-8', body: '<!doctype html><title>Sign in</title>' };
      if (app === null) return undefined;
      if (provider === 'apple' && app === 'setup') {
        // The iCloud session check, called from the app's page: a signed-out session answers 421.
        const which = variant.get('apple') ?? 'signed-in';
        return {
          status: which === 'signed-out' ? 421 : 200,
          type: 'application/json',
          headers: {
            'access-control-allow-origin': String(headers.origin ?? ''),
            'access-control-allow-credentials': 'true',
          },
          body: readFileSync(join(PAGES, 'apple', `validate-${which}.json`)),
        };
      }
      const file = join(PAGES, provider, `${variant.get(provider) ?? 'signed-in'}.html`);
      return { type: 'text/html; charset=utf-8', body: readFileSync(file) };
    },
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-identity-'));
  chromium = await startTestChromium({ profileDir });
  browser = await attachBrowser(chromium.endpoint);
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await chromium?.stop();
  await server?.close();
  rmSync(profileDir, { recursive: true, force: true });
});

async function read(provider: BrowserProvider, which: Variant): Promise<IdentityRead> {
  variant.set(provider, which);
  const { page } = await browser.newPage();
  try {
    return await readSignedInIdentity(page, provider, server.origins(provider), { timeoutMs: 1_500 });
  } finally {
    await page.close();
  }
}

const EXPECTED: Record<BrowserProvider, { accountKey: string; label: string; tenant: string | null }> = {
  google: { accountKey: 'ada@example.com', label: 'ada@example.com', tenant: null },
  microsoft: {
    accountKey: '72f988bf-86f1-41af-91ab-2d7cd011db47:ada@contoso.com',
    label: 'ada@contoso.com',
    tenant: '72f988bf-86f1-41af-91ab-2d7cd011db47',
  },
  slack: { accountKey: 'slack:T0001:U0001', label: 'Acme', tenant: null },
  whatsapp: { accountKey: 'whatsapp:+15550001234', label: '+15550001234', tenant: null },
  apple: { accountKey: 'ada@icloud.com', label: 'ada@icloud.com', tenant: null },
};

describe.skipIf(process.platform === 'win32')('readSignedInIdentity on fixture pages', () => {
  for (const provider of Object.keys(EXPECTED) as BrowserProvider[]) {
    it(`reads the ${provider} identity, the signed-out state and a changed page`, async () => {
      const signedIn = await read(provider, 'signed-in');
      expect(signedIn).toEqual({ kind: 'signed-in', identity: { provider, ...EXPECTED[provider] } });
      // Nothing of the session leaves the page.
      expect(JSON.stringify(signedIn)).not.toMatch(/xoxc|login\.windows\.net/);
      expect(await read(provider, 'signed-out')).toEqual({ kind: 'signed-out' });
      expect(await read(provider, 'changed')).toEqual({ kind: 'needs-update' });
    }, 30_000);
  }
});

describe.skipIf(process.platform === 'win32')('the Microsoft identity without a tenant (recorded fallback)', () => {
  it('identifies the account by its address alone when the page shows no tenant', async () => {
    expect(await read('microsoft', 'no-tenant')).toEqual({
      kind: 'signed-in',
      identity: { provider: 'microsoft', accountKey: 'ada@contoso.com', label: 'ada@contoso.com', tenant: null },
    });
  }, 30_000);
});

describe.skipIf(process.platform === 'win32')('the Microsoft identity on the real page shapes', () => {
  it('reads the account that the active-account filter names when the cache holds 2 accounts', async () => {
    expect(await read('microsoft', 'two-accounts')).toEqual({
      kind: 'signed-in',
      identity: {
        provider: 'microsoft',
        accountKey: '0f0f0f0f-1111-2222-3333-444444444444:grace@fabrikam.com',
        label: 'grace@fabrikam.com',
        tenant: '0f0f0f0f-1111-2222-3333-444444444444',
      },
    });
  }, 30_000);

  it('reads the page on an alias origin of the app, where the old address redirects', async () => {
    variant.set('microsoft', 'signed-in');
    const fixture = server.origins('microsoft');
    const moved = fixture.app.personalMail!;
    // The app moved to another origin, and the old one is now an alias.
    const origins = { ...fixture, app: { ...fixture.app, mail: moved }, appAliases: { mail: [fixture.app.mail!] } };
    const { page } = await browser.newPage();
    try {
      await page.goto(`${fixture.app.mail!}/mail/`);
      const read = await readSignedInIdentity(page, 'microsoft', origins, { timeoutMs: 1_500, navigate: false });
      expect(read).toEqual({ kind: 'signed-in', identity: { provider: 'microsoft', ...EXPECTED.microsoft } });
    } finally {
      await page.close();
    }
  }, 30_000);
});
