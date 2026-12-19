import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attachBrowser, type AttachedBrowser } from '../../shared/node/browser-session/attach';
import { startTestChromium, type TestChromium } from '../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../../shared/node/browser-session/testing/fixturePageServer';
import type { BrowserSession } from './index';
import { verifyBrowserIdentity } from './verificationRead';

const pages = join(__dirname, '..', '..', 'shared', 'node', 'browser-session', 'testing', 'pages', 'identity');
const microsoftPage = `<!doctype html><title>Outlook</title><div id="app">Mail</div><script>
  const one={homeAccountId:'one.72f988bf-86f1-41af-91ab-2d7cd011db47',localAccountId:'one',realm:'72f988bf-86f1-41af-91ab-2d7cd011db47',username:'ada@contoso.com'};
  const two={homeAccountId:'two.0f0f0f0f-1111-2222-3333-444444444444',localAccountId:'two',realm:'0f0f0f0f-1111-2222-3333-444444444444',username:'grace@fabrikam.com'};
  const key=(a)=>'msal.3|'+a.homeAccountId+'|login.windows.net|'+a.realm;
  localStorage.setItem('msal.3.account.keys',JSON.stringify([key(one),key(two)]));
  localStorage.setItem(key(one),JSON.stringify(one)); localStorage.setItem(key(two),JSON.stringify(two));
  const active=new URLSearchParams(location.search).get('login_hint')===two.username?two:one;
  localStorage.setItem('msal.test.active-account-filters',JSON.stringify({homeAccountId:active.homeAccountId,localAccountId:active.localAccountId}));
  setTimeout(()=>fetch('/owa/service.svc?action=GetItem',{method:'POST',body:'{}'}),30);
</script>`;
const slackPage = `<!doctype html><title>Slack</title><div id="app">Slack</div><script>
  localStorage.setItem('localConfig_v2',JSON.stringify({lastActiveTeamId:'T0001',teams:{T0001:{id:'T0001',user_id:'U0001',name:'One'}}}));
  setTimeout(()=>fetch('/api/client.userBoot',{method:'POST',body:''}),30);
</script>`;

let server: FixturePageServer;
let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let slackAuth: 'valid' | 'other' | 'signed-out' = 'valid';
let microsoftAuth: 'valid' | 'signed-out' = 'valid';

beforeAll(async () => {
  server = await startFixturePageServer(pages, {
    route: ({ provider, app, method, path }) => {
      if (provider === 'microsoft' && app === 'signin')
        return { type: 'text/html; charset=utf-8', body: '<!doctype html><title>Sign in</title>' };
      if (provider === 'microsoft' && app === 'mail') {
        if (microsoftAuth === 'signed-out' && method === 'GET')
          return { status: 302, headers: { location: `${server.origins('microsoft').signIn}/login` }, body: '' };
        if (method === 'POST') return { type: 'application/json', body: '{}' };
        return { type: 'text/html; charset=utf-8', body: microsoftPage };
      }
      if (provider === 'slack' && app === 'client') {
        if (path.startsWith('/api/auth.test'))
          return {
            type: 'application/json',
            body: JSON.stringify(
              slackAuth === 'signed-out'
                ? { ok: false, error: 'invalid_auth' }
                : { ok: true, team_id: slackAuth === 'other' ? 'T0002' : 'T0001', user_id: 'U0001' },
            ),
          };
        if (method === 'POST') return { type: 'application/json', body: '{"ok":true}' };
        return { type: 'text/html; charset=utf-8', body: slackPage };
      }
      return undefined;
    },
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-idle-verify-'));
  chromium = await startTestChromium({ profileDir });
  browser = await attachBrowser(chromium.endpoint);
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await chromium?.stop();
  await server?.close();
  rmSync(profileDir, { recursive: true, force: true });
});

function session(): Promise<Pick<BrowserSession, 'withAccountPage' | 'origins'>> {
  return Promise.resolve({
    origins: (provider) => server.origins(provider),
    async withAccountPage(_account, run) {
      const { page } = await browser.newPage();
      try {
        return await run(page);
      } finally {
        await page.close();
      }
    },
  });
}

describe.skipIf(process.platform === 'win32')('idle verification browser adapter', () => {
  it('interrupts a pending navigation before returning the page lease', async () => {
    const abort = new AbortController();
    const { page } = await browser.newPage();
    let closedBeforeRelease = false;
    await page.route('**/*', () => abort.abort());
    const port = await session();
    try {
      const result = await verifyBrowserIdentity(
        async () => ({
          ...port,
          async withAccountPage(_account, read) {
            try {
              return await read(page);
            } finally {
              closedBeforeRelease = page.isClosed();
            }
          },
        }),
        { provider: 'google', accountKey: 'fixture@example.com', generation: 1 },
        abort.signal,
      );
      expect(result).toBe('unavailable');
      expect(closedBeforeRelease).toBe(true);
    } finally {
      await page.close();
    }
  });

  it('selects and verifies the second Microsoft identity with its tenant', async () => {
    expect(
      await verifyBrowserIdentity(
        session,
        {
          provider: 'microsoft',
          accountKey: '0f0f0f0f-1111-2222-3333-444444444444:grace@fabrikam.com',
          generation: 1,
        },
        new AbortController().signal,
      ),
    ).toBe('verified');
    expect(
      server
        .requests()
        .some(
          (request) => request.provider === 'microsoft' && request.path.includes('login_hint=grace%40fabrikam.com'),
        ),
    ).toBe(true);
  }, 30_000);

  it('reports an explicit Microsoft redirect to sign-in', async () => {
    microsoftAuth = 'signed-out';
    try {
      expect(
        await verifyBrowserIdentity(
          session,
          {
            provider: 'microsoft',
            accountKey: '0f0f0f0f-1111-2222-3333-444444444444:grace@fabrikam.com',
            generation: 1,
          },
          new AbortController().signal,
        ),
      ).toBe('sign-in-needed');
    } finally {
      microsoftAuth = 'valid';
    }
  }, 30_000);

  it('verifies Slack through auth.test and rejects a sibling workspace', async () => {
    slackAuth = 'valid';
    expect(
      await verifyBrowserIdentity(
        session,
        {
          provider: 'slack',
          accountKey: 'slack:T0001:U0001',
          generation: 1,
        },
        new AbortController().signal,
      ),
    ).toBe('verified');
    slackAuth = 'other';
    expect(
      await verifyBrowserIdentity(
        session,
        {
          provider: 'slack',
          accountKey: 'slack:T0001:U0001',
          generation: 1,
        },
        new AbortController().signal,
      ),
    ).toBe('unavailable');
    slackAuth = 'signed-out';
    expect(
      await verifyBrowserIdentity(
        session,
        {
          provider: 'slack',
          accountKey: 'slack:T0001:U0001',
          generation: 1,
        },
        new AbortController().signal,
      ),
    ).toBe('sign-in-needed');
  }, 30_000);
});
