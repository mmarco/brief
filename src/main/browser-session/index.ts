import { withRequestTurns } from '../../shared/node/browser-session/requestTurns';
/**
 * The browser session of main (add-browser-session-sources D1, D2, D3): the one Chrome runtime, the page leases
 * and the visible sign-in window, composed once. Main creates it lazily on its first use, so boot starts no
 * Chrome, and stops it on quit.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { Page } from 'playwright-core';
import type { BrowserAccountKey, BrowserProvider } from '../../shared/web/browserSession';
import { attachBrowser, type AttachedBrowser } from '../../shared/node/browser-session/attach';
import { PROVIDER_ORIGINS, type ProviderOriginSet } from '../../shared/node/browser-session/providerOrigins';
import { devFixtures } from '../devFixturePort';
import { systemClock, type Clock } from './clock';
import { browserLaunchPlan, type BrowserLaunchResult } from './fixtureMode';
import { BrowserPageLeases, type AcquireOptions, type LeasePurpose } from './leases';
import { BrowserRuntime, type BrowserProcess, type BrowserSpawnOptions } from './runtime';
import { BrowserVisibility } from './visibility';
import { browserProfileDir } from './profile';
import {
  removeProviderSiteData,
  replayPendingSiteDataRemovals,
  type SiteDataBrowser,
  type SiteDataDeps,
  type SiteDataJournal,
} from './siteData';

/** Chrome stops after this long with no lease, no waiter and no hold (D2). */
export const BROWSER_IDLE_STOP_MS = 60_000;

export interface BrowserSessionDeps {
  userData: string;
  executablePath: string;
  isUsable(account: BrowserAccountKey, purpose?: LeasePurpose): boolean;
  clock?: Clock;
  idleStopMs?: number;
  spawn?(command: string, args: string[], options: BrowserSpawnOptions): BrowserProcess;
  /** More Chrome flags. Tests add the test Chromium's flags. */
  extraArgs?: readonly string[];
  attach?(endpoint: string): Promise<AttachedBrowser>;
  /** The provider origins for run specs. Defaults to `PROVIDER_ORIGINS`; fixture mode gives loopback origins. */
  origins?(provider: BrowserProvider): ProviderOriginSet;
  /** Wraps the runtime. Tests use it to start a visible session headless (`headlessOnly`). */
  runtimeAdapter?(runtime: BrowserRuntime): BrowserRuntimePort;
  /**
   * The durable journal of site-data removals (D11). Its pending removals run when the session is created, before a
   * lease of that provider is granted. Defaults to a journal in memory.
   */
  siteDataJournal?: SiteDataJournal;
}

/** What the leases and the visible window use of the runtime. */
export type BrowserRuntimePort = Pick<BrowserRuntime, 'start' | 'startVisible' | 'stop' | 'endpoint' | 'mode'>;

export interface BrowserSession {
  runtime: BrowserRuntimePort;
  leases: BrowserPageLeases;
  visibility: BrowserVisibility;
  /**
   * Runs `run` with the account's page while it holds the account's lease, and releases the lease after. `check`: the
   * identity read of an account that needs an update (`updateCheck.ts`).
   */
  withAccountPage<T>(
    account: BrowserAccountKey,
    run: (page: Page) => Promise<T>,
    signal: AbortSignal,
    o?: Pick<AcquireOptions, 'feature' | 'purpose' | 'background' | 'onYield'>,
  ): Promise<T>;
  /** The origins that collectors of `provider` use: the provider's own, or the fixture page server's (D10). */
  origins(provider: BrowserProvider): ProviderOriginSet;
  /** Removes the provider's site data (D11) while every lease is held. A visible session finishes first. */
  removeSiteData(provider: BrowserProvider): Promise<void>;
  /** The site-data dependencies for a caller that already holds every lease, such as a visible session. */
  siteDataDeps(withBrowser: SiteDataDeps['withBrowser']): SiteDataDeps;
  shutdown(): Promise<void>;
  /** Ends the running Chrome at once, without waiting (a signal or the exit of main). */
  killNow(): void;
  /** At the start of Brief: ends a Chrome that an earlier run left on the profile. Starts no Chrome. */
  stopOrphan(): Promise<void>;
}

function memorySiteDataJournal(): SiteDataJournal {
  const pending = new Map<BrowserProvider, number>();
  return {
    request: (provider, at) => void (pending.has(provider) || pending.set(provider, at)),
    pending: () => [...pending.keys()],
    complete: (provider) => void pending.delete(provider),
  };
}

export function createBrowserSession(deps: BrowserSessionDeps): BrowserSession {
  const clock = deps.clock ?? systemClock;
  const attach = deps.attach ?? attachBrowser;
  const journal = deps.siteDataJournal ?? memorySiteDataJournal();
  const origins = (provider: BrowserProvider): ProviderOriginSet =>
    deps.origins ? deps.origins(provider) : PROVIDER_ORIGINS[provider];
  /** Providers whose journaled removal failed: their leases are refused until a removal succeeds. */
  const unremoved = new Set<BrowserProvider>();
  const baseRuntime = new BrowserRuntime({
    executablePath: deps.executablePath,
    userData: deps.userData,
    spawn: deps.spawn ?? ((command, args, options) => spawn(command, args, options)),
    clock,
    ...(deps.extraArgs ? { extraArgs: deps.extraArgs } : {}),
    ...(deps.attach ? { attach: deps.attach } : {}),
  });
  const runtime: BrowserRuntimePort = deps.runtimeAdapter ? deps.runtimeAdapter(baseRuntime) : baseRuntime;
  const leases = new BrowserPageLeases({
    runtime,
    clock,
    idleStopMs: deps.idleStopMs ?? BROWSER_IDLE_STOP_MS,
    isUsable: (account, purpose) => !unremoved.has(account.provider) && deps.isUsable(account, purpose),
    ...(deps.attach ? { attach: deps.attach } : {}),
  });
  const visibility = new BrowserVisibility({ runtime, leases, ...(deps.attach ? { attach: deps.attach } : {}) });

  const withHiddenBrowser = async <T>(run: (browser: SiteDataBrowser) => Promise<T>): Promise<T> => {
    const { endpoint } = await runtime.start('hidden');
    const browser = await attach(endpoint);
    try {
      return await run(browser);
    } finally {
      await browser.close().catch(() => undefined);
    }
  };
  const siteDataDeps = (withBrowser: SiteDataDeps['withBrowser']): SiteDataDeps => ({
    journal,
    now: () => clock.now(),
    origins,
    withBrowser,
  });

  const pending = journal.pending();
  if (pending.length > 0) {
    const replay = replayPendingSiteDataRemovals(siteDataDeps(withHiddenBrowser)).catch(() => {
      for (const provider of journal.pending()) unremoved.add(provider);
    });
    leases.blockProviders(pending, replay);
  }

  return {
    runtime,
    leases,
    visibility,
    async withAccountPage(account, run, signal, o) {
      const lease = await leases.acquire(account, signal, o);
      try {
        const page = await leases.pageOf(lease);
        return await withRequestTurns(lease.turns, () => run(page));
      } finally {
        lease.release();
      }
    },
    origins,
    async removeSiteData(provider) {
      // A sign-in can finish its read while this removal waits for the lease hold.
      journal.request(provider, clock.now());
      const hold = await leases.holdAll();
      try {
        await removeProviderSiteData(provider, siteDataDeps(withHiddenBrowser));
        unremoved.delete(provider);
      } finally {
        hold.release();
      }
    },
    siteDataDeps,
    async shutdown() {
      await leases.shutdown();
      await runtime.stop();
    },
    killNow: () => baseRuntime.killNow(),
    stopOrphan: () => baseRuntime.stopOrphan(),
  };
}

export interface LazyBrowserSession {
  /** The session, created on the first call. Creating it starts no Chrome. A failed creation is tried again. */
  get(): Promise<BrowserSession>;
  /** The session if a caller created it, otherwise null. */
  current(): BrowserSession | null;
  /** Stops Chrome of a created session, also of one still being created. Creates nothing. */
  shutdown(): Promise<void>;
  /** Ends the Chrome of a created session at once, without waiting. Creates nothing. */
  killNow(): void;
  /** At the start of Brief: ends a Chrome that an earlier run left on the profile, if the profile exists. */
  stopOrphan(): Promise<void>;
}

export function createLazyBrowserSession(
  create: () => Promise<BrowserSession>,
  hasProfile: () => boolean = () => true,
): LazyBrowserSession {
  let session: BrowserSession | null = null;
  let pending: Promise<BrowserSession> | null = null;
  const lazy: LazyBrowserSession = {
    get: () =>
      (pending ??= create().then(
        (created) => (session = created),
        (error: unknown) => {
          pending = null;
          throw error;
        },
      )),
    current: () => session,
    shutdown: async () => {
      const created = await pending?.catch(() => null);
      await created?.shutdown();
    },
    killNow: () => session?.killNow(),
    stopOrphan: async () => {
      // No profile folder: no earlier Chrome, and no reason to look for Chrome at all.
      if (!hasProfile()) return;
      await (await lazy.get()).stopOrphan();
    },
  };
  return lazy;
}

/** Google Chrome is not installed or cannot run, so the browser session is unavailable (spec "The supported browser must be installed"). */
export class ChromeUnavailableError extends Error {
  constructor(readonly reason: 'not-installed' | 'not-executable') {
    super(`Google Chrome is necessary for this source (${reason})`);
    this.name = 'ChromeUnavailableError';
  }
}

/**
 * Main's lazy browser session. It makes its launch plan on its first use only, so boot neither looks for Chrome
 * nor starts it. The plan is the installed Chrome and the provider origins, or in fixture mode the test Chromium and
 * the fixture page server (D10). While Chrome is unavailable, every use rejects with `ChromeUnavailableError` and the
 * next use looks again.
 */
export function createMainBrowserSession(o: {
  userData: string;
  plan?: () => Promise<BrowserLaunchResult>;
  spawn?(command: string, args: string[], options: BrowserSpawnOptions): BrowserProcess;
  siteDataJournal?: SiteDataJournal;
  /** Which accounts get a page lease. Main reads `browser_accounts` (`browserAccountUsable`). */
  isUsable?(account: BrowserAccountKey, purpose?: LeasePurpose): boolean;
}): LazyBrowserSession {
  return createLazyBrowserSession(
    async () => {
      const plan = await (o.plan ?? (() => browserLaunchPlan(process.env, devFixtures())))();
      if (plan.kind !== 'launch') throw new ChromeUnavailableError(plan.reason);
      return createBrowserSession({
        userData: o.userData,
        executablePath: plan.executablePath,
        extraArgs: plan.extraArgs,
        origins: plan.origins,
        isUsable: o.isUsable ?? (() => false),
        ...(o.spawn ? { spawn: o.spawn } : {}),
        ...(o.siteDataJournal ? { siteDataJournal: o.siteDataJournal } : {}),
      });
    },
    () => existsSync(browserProfileDir(o.userData)),
  );
}
