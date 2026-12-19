/**
 * The shared parts of the resilience harness of a browser source (make-source-imports-resilient D13). A browser
 * source runs the suite on its fixture pages: 1 fixture page server and 1 test Chromium for the test file, and a new
 * fixture route and a new page for each fault. `resilienceRun` turns 1 run of the source's driver into the outcome
 * that the suite reads.
 *
 * Use:
 *
 * ```ts
 * const browser = useBrowserFixture();
 * sourceItemResilienceSuite({
 *   source: 'gmail',
 *   containers: { none: '…' },
 *   async setup(fault, clock) {
 *     const fixture = createXWebFixture(…);
 *     browser.serve(fixture.route);
 *     const page = await browser.newPage();
 *     …
 *     return { db, accountId, run: () => resilienceRun(() => runXSource(db, client, account, { now: clock.now })), … };
 *   },
 * });
 * ```
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll } from 'vitest';
import { attachBrowser, type AttachedBrowser, type Page } from '../../shared/node/browser-session/attach';
import type { ProviderOriginSet } from '../../shared/node/browser-session/providerOrigins';
import { startTestChromium, type TestChromium } from '../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
  type FixtureRoute,
} from '../../shared/node/browser-session/testing/fixturePageServer';
import type { Db } from '../../db/index';
import { browserAccountState, setBrowserAccountState } from '../../db/browser/browserAccounts';
import { getSourceConnection } from '../../db/source/sourceAccounts';
import { browserAccountOfRun, recordBrowserFailure } from '../../main/browser-session/repairIpc';
import { recordBrowserRunStop } from '../../main/browser-session/runFailure';
import type { BrowserProvider } from '../../shared/web/browserSession';
import { isFailureCode } from '../../shared/web/sourceFailureCodes';
import type { SourceKind } from '../../source/kinds';
import type { ResilienceSetup } from './sourceItemResilience';

export interface BrowserFixture {
  /** The fixture pages answer through `route` until the next call. Call it in each `setup`. */
  serve(route: FixtureRoute): void;
  /** The fixture origins of a provider, for the source's browser client. */
  origins(provider: BrowserProvider): ProviderOriginSet;
  /** A new page in the test Chromium. Close it in the setup's `close`. */
  newPage(): Promise<Page>;
}

/**
 * Starts 1 fixture page server and 1 test Chromium before the tests of the file, and stops them after. Call it at the
 * top level of the suite file.
 */
export function useBrowserFixture(): BrowserFixture {
  let server: FixturePageServer | undefined;
  let chromium: TestChromium | undefined;
  let browser: AttachedBrowser | undefined;
  let profileDir: string | undefined;
  let route: FixtureRoute | null = null;

  beforeAll(async () => {
    server = await startFixturePageServer(join(tmpdir(), 'brief-no-static-pages'), {
      route: (request) => route?.(request),
    });
    profileDir = mkdtempSync(join(tmpdir(), 'brief-resilience-browser-'));
    chromium = await startTestChromium({ profileDir });
    browser = await attachBrowser(chromium.endpoint);
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await chromium?.stop();
    await server?.close();
    if (profileDir) rmSync(profileDir, { recursive: true, force: true });
  });

  const started = <T>(value: T | undefined): T => {
    if (value === undefined) throw new Error('the browser fixture starts in beforeAll');
    return value;
  };
  return {
    serve: (next) => {
      route = next;
    },
    origins: (provider) => started(server).origins(provider),
    newPage: async () => (await started(browser).newPage()).page,
  };
}

/** The browser account of 1 source account in the suite: what main's failure path reads and writes. */
export interface BrowserResilienceAccount {
  db: Db;
  source: SourceKind;
  accountId: string;
  now(): number;
}

/**
 * 1 run of a source's driver, as the suite reads it: `yielded` or `completed`, or `failed` with the code of the error.
 * An error with no code of the shared table gives `source-check-failed`, as the sync runtime records it. With
 * `account`, a failed run goes through main's own failure path for a browser source (`onRunFailure`,
 * src/main/runtime.ts): the stop of the source and the browser account's state, as `accountStopped` then reads them.
 */
export async function resilienceRun(
  work: () => Promise<{ yielded?: boolean | undefined }>,
  account?: BrowserResilienceAccount,
): ReturnType<ResilienceSetup['run']> {
  try {
    const result = await work();
    return { state: result.yielded === true ? 'yielded' : 'completed' };
  } catch (error) {
    if (account) browserRunFailed(account, error);
    const code = error !== null && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
    return { state: 'failed', errorCode: isFailureCode(code) ? code : 'source-check-failed' };
  }
}

/**
 * Main's failure path for a failed run of a browser source: `recordBrowserRunStop`, then `recordBrowserFailure`,
 * which `browserRepair.runFailed` calls. The browser account is connected before the first run (`connectBrowserAccount`).
 */
export function browserRunFailed(account: BrowserResilienceAccount, error: unknown): void {
  const stop = recordBrowserRunStop(
    account.db,
    account.source,
    account.accountId,
    getSourceConnection(account.db, account.accountId).generation,
    error,
  );
  if (stop) recordBrowserFailure(account.db, stop.account, stop.category, account.now());
}

/** Gives the source account's browser account the state `connected`, as a completed sign-in leaves it. */
export function connectBrowserAccount(account: BrowserResilienceAccount): void {
  const key = browserAccountOfRun(account.db, account.source, account.accountId);
  if (!key) throw new Error(`${account.source} has no browser account`);
  setBrowserAccountState(account.db, key, 'connected', account.now());
}

/** True when the browser account of the source account is in any state but `connected` (`accountStopped`). */
export function browserAccountStopped(account: BrowserResilienceAccount): boolean {
  const key = browserAccountOfRun(account.db, account.source, account.accountId);
  const state = key ? browserAccountState(account.db, key) : null;
  return state !== null && state !== 'connected';
}
