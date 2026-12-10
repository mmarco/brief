/**
 * The iCloud web session of the fixture pages (add-browser-session-sources D10, groups 10 and 11): the app page at
 * `/` of the `icloud` host, which makes the app's session check on load, and the check on the `setup` host. The check
 * lists every service at the app's own origin, so the source fixtures answer the service calls on that host.
 */
import type { FixtureRoute } from './fixturePageServer';
import { appleValidateAnswer, signedInPage } from './signInFixture';

export interface IcloudSessionFixture {
  route: FixtureRoute;
  /** The session checks the fixture answered. */
  checks(): number;
}

/** `account()`: the signed-in Apple Account's address, or null for a lost session. */
export function createIcloudSessionFixture(o: { account(): string | null }): IcloudSessionFixture {
  let checks = 0;
  return {
    checks: () => checks,
    route(request) {
      if (request.provider !== 'apple') return undefined;
      const path = new URL(request.path, 'http://fixture.invalid').pathname;
      if (request.app === 'icloud' && request.method === 'GET' && path === '/') {
        const email = o.account();
        return { type: 'text/html; charset=utf-8', body: signedInPage('apple', email ? { email } : {}) };
      }
      if (request.app === 'setup' && path === '/setup/ws/1/validate') {
        checks++;
        if (request.method === 'OPTIONS')
          return {
            status: 204,
            headers: {
              'access-control-allow-origin': String(request.headers.origin ?? ''),
              'access-control-allow-credentials': 'true',
            },
            body: '',
          };
        const email = o.account();
        return appleValidateAnswer(email ? { email } : undefined, request.headers.origin);
      }
      return undefined;
    },
  };
}
