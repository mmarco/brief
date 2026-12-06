/**
 * Test-only: Outlook Mail in main wired as src/main/runtime.ts wires it, over an in-memory database. Microsoft's
 * side is the dev fixture: the fake sign-in (fixtureMicrosoftAuth, one port per mode, recording every interactive
 * request) and the fixture mailboxes, which the real driver reads in process (`runSourceSpec`). The credential store
 * is real, under `<userData>/connector-state`, with the plain cipher. The caller mocks `electron` (app.getPath →
 * `userData`) and removes `userData` afterwards.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { vi } from 'vitest';
import { open, type Db } from '../../../../db/index';
import { microsoftAccount } from '../../../../db/microsoft/microsoftAccounts';
import { createOutlookGraph } from '../../../../connectors/outlook-mail/graph-client';
import type { OutlookFixtureMode } from '../../../../shared/web/microsoft';
import type { ConnectorState } from '../../../../shared/web/types';
import { createConnectorStatusNotifier, createConnectorStatusSetter } from '../../../connectorStatusNotifier';
import { createDevFixtures } from '../../../devFixtures';
import { installDevFixtures, type DevFixtures } from '../../../devFixturePort';
import { MicrosoftAuthError, type MicrosoftAuthPort } from '../../../microsoft/authPort';
import { microsoftCacheExists, type MicrosoftCipher } from '../../../microsoft/credentialStore';
import { fixtureMicrosoftAuth } from '../../../microsoft/testing/fixtureAuth';
import { runSourceSpec } from '../../../sourceDispatch';
import type { BackfillSpec, RunBackfillResult } from '../../../workers/backfill-protocol';
import { RunSlots } from '../../runSlots';
import type { SourceContext } from '../../context';
import type { SourceModule } from '../../module';
import { setMicrosoftConnectionForTests } from '../connection';
import { createOutlookMailSource, MICROSOFT_SIGN_IN_SLOT } from '../outlookMail';

export interface OutlookHarnessOptions {
  userData: string;
  /** BRIEF_OUTLOOK_MAIL_FIXTURE's scenario, or null for a build without the fixture. */
  mode: OutlookFixtureMode | null;
  /** Without the fixture: BRIEF_MICROSOFT_CLIENT_ID (null: none configured). */
  clientId?: string | null;
  /** The tenant refuses the sign-in basics themselves (AADSTS90094). */
  blockSignIn?: boolean;
}

export interface InteractiveCall {
  scopes: readonly string[];
  loginHint?: string;
  prompt: 'select_account' | 'consent';
}

export interface OutlookHarness {
  db: Db;
  ctx: SourceContext;
  runs: RunSlots;
  outlook: ReturnType<typeof createOutlookMailSource>;
  module: SourceModule;
  /** Every interactive sign-in or consent Brief asked Microsoft for (all harnesses of one Microsoft). */
  authCalls: InteractiveCall[];
  /** Every silent token request, by home account id. */
  silentCalls: string[];
  /** Every silent token request that forced a refresh, by home account id. */
  forcedRefreshes: string[];
  lastInteractive(): InteractiveCall | undefined;
  /** Every spec this launch dispatched to the (in-process) worker. */
  backfills(): BackfillSpec[];
  /** Microsoft's answers change: the administrator approved, say. */
  setMode(mode: OutlookFixtureMode): void;
  /** Microsoft rejects the account's refresh credential from now on (`invalid_grant`). */
  revoke(key: string): void;
  /** The account's next `times` silent token requests fail with `error` (a refusal, or a server error). */
  failSilent(key: string, error: Error, times?: number): void;
  /** The next `times` interactive sign-ins or consents fail with `error` before Microsoft's page opens. */
  failInteractive(error: Error, times?: number): void;
  /** The next `times` metadata dispatches fail in the worker with `error`. */
  failBackfills(error: Error, times?: number): void;
  credentialExists(key: string): boolean;
  /** Wait until no Outlook run (sign-in, import, files) is in flight; throws if one never ends. */
  settled(): Promise<void>;
  /** Quit and launch again: same profile and the same Microsoft, a fresh main. */
  relaunch(): OutlookHarness;
  dispose(): Promise<void>;
}

const plainCipher: MicrosoftCipher = {
  encrypt: async (text) => Buffer.from(text, 'utf8'),
  decrypt: async (data) => data.toString('utf8'),
};

const rawMode = (mode: OutlookFixtureMode): string => (mode === 'default' ? '1' : mode);

/** What outlives a relaunch: the profile, and Microsoft's side (mailboxes, sign-in, refusals). */
interface Shared {
  o: OutlookHarnessOptions;
  db: Db;
  stateDir: string;
  env: NodeJS.ProcessEnv;
  fixtures: DevFixtures | null;
  mode: { current: OutlookFixtureMode | null };
  ports: Map<OutlookFixtureMode, MicrosoftAuthPort>;
  revoked: Set<string>;
  silentFailures: Map<string, { error: Error; left: number }>;
  interactiveFailure: { error: Error | null; left: number };
  authCalls: InteractiveCall[];
  silentCalls: string[];
  forcedRefreshes: string[];
}

export function outlookHarness(o: OutlookHarnessOptions): OutlookHarness {
  const stateDir = join(o.userData, 'connector-state');
  mkdirSync(stateDir, { recursive: true });
  const env: NodeJS.ProcessEnv = o.mode ? { BRIEF_OUTLOOK_MAIL_FIXTURE: rawMode(o.mode) } : {};
  if (!o.mode) vi.stubEnv('BRIEF_MICROSOFT_CLIENT_ID', o.clientId ?? '');
  return launch({
    o,
    db: open(':memory:'),
    stateDir,
    env,
    fixtures: o.mode ? createDevFixtures(env) : null,
    mode: { current: o.mode },
    ports: new Map(),
    revoked: new Set(),
    silentFailures: new Map(),
    interactiveFailure: { error: null, left: 0 },
    authCalls: [],
    silentCalls: [],
    forcedRefreshes: [],
  });
}

function launch(s: Shared): OutlookHarness {
  installDevFixtures(s.fixtures);
  const port = (): MicrosoftAuthPort => {
    const mode = s.mode.current ?? 'default';
    let p = s.ports.get(mode);
    if (!p) s.ports.set(mode, (p = fixtureMicrosoftAuth(mode, Date.now, { blockSignIn: !!s.o.blockSignIn })));
    return p;
  };
  const auth: MicrosoftAuthPort = {
    interactive: (opts) => {
      s.authCalls.push({
        scopes: [...opts.scopes],
        prompt: opts.prompt,
        ...(opts.loginHint !== undefined ? { loginHint: opts.loginHint } : {}),
      });
      if (s.interactiveFailure.error && s.interactiveFailure.left > 0) {
        s.interactiveFailure.left--;
        return Promise.reject(s.interactiveFailure.error);
      }
      return port().interactive(opts);
    },
    silent: async (opts) => {
      s.silentCalls.push(opts.homeAccountId);
      if (opts.forceRefresh) s.forcedRefreshes.push(opts.homeAccountId);
      if (s.revoked.has(opts.homeAccountId)) throw new MicrosoftAuthError('AADSTS700082', null, 'invalid_grant');
      const failure = s.silentFailures.get(opts.homeAccountId);
      if (failure && failure.left > 0) {
        failure.left--;
        throw failure.error;
      }
      return port().silent(opts);
    },
  };
  setMicrosoftConnectionForTests({
    stateDir: () => s.stateDir,
    cipher: () => plainCipher,
    auth: () => auth,
    me: (accessToken, signal) => {
      if (!s.fixtures) throw new Error('no Microsoft without the fixture');
      return createOutlookGraph({
        accessToken,
        expiresAtMs: Date.now() + 600_000,
        signal,
        fetchImpl: s.fixtures.outlookGraphFetch(),
      }).me();
    },
    log: () => undefined,
  });
  const specs: BackfillSpec[] = [];
  const backfillFailure = { error: null as Error | null, left: 0 };
  const dbPath = join(s.o.userData, 'brief.db');
  const backfill = vi.fn(
    async (
      spec: BackfillSpec,
      signal?: AbortSignal,
      _priority?: unknown,
      maxCommittedPages?: number,
    ): Promise<RunBackfillResult> => {
      specs.push(spec);
      if (backfillFailure.error && backfillFailure.left > 0 && spec.kind === 'outlook-mail' && spec.step !== 'files') {
        backfillFailure.left--;
        throw backfillFailure.error;
      }
      const out = await runSourceSpec(s.db, dbPath, spec, {
        signal: signal ?? new AbortController().signal,
        phoneRegion: 'US',
        ...(maxCommittedPages !== undefined ? { maxCommittedPages } : {}),
        onTokens: () => undefined,
        fetchFor: () => fetch,
        loadCalendarNative: () => {
          throw new Error('unused');
        },
        loadContactsNative: () => {
          throw new Error('unused');
        },
      });
      if (out.type !== 'backfill') throw new Error('unexpected result');
      return out.result;
    },
  );
  const runs = new RunSlots();
  const connectorStatus = new Map<string, ConnectorState>();
  const ctx: SourceContext = {
    get db() {
      return s.db;
    },
    runs,
    connectorStatus,
    setStatus: createConnectorStatusSetter(
      connectorStatus,
      createConnectorStatusNotifier(() => undefined),
    ),
    backfill: backfill as unknown as SourceContext['backfill'],
    scheduledAborts: new Map(),
    scheduledSettlements: new Map(),
    stopScheduled: async () => undefined,
    statusChanged: vi.fn(),
  };
  const outlook = createOutlookMailSource(ctx);
  const busy = (): boolean => runs.keys('outlook-mail:').length > 0 || runs.controller(MICROSOFT_SIGN_IN_SLOT) !== null;
  const settled = async (): Promise<void> => {
    for (let i = 0; i < 2000 && busy(); i++) await new Promise((r) => setTimeout(r, 10));
    if (busy()) throw new Error(`Outlook runs never settled: ${runs.keys().join(', ')}`);
  };
  return {
    db: s.db,
    ctx,
    runs,
    outlook,
    module: outlook.module,
    authCalls: s.authCalls,
    silentCalls: s.silentCalls,
    forcedRefreshes: s.forcedRefreshes,
    lastInteractive: () => s.authCalls.at(-1),
    backfills: () => [...specs],
    setMode(mode) {
      s.mode.current = mode;
      s.env.BRIEF_OUTLOOK_MAIL_FIXTURE = rawMode(mode);
    },
    revoke(key) {
      const account = microsoftAccount(s.db, key);
      if (!account) throw new Error('unknown account');
      s.revoked.add(account.homeAccountId);
    },
    failSilent(key, error, times = 1) {
      const account = microsoftAccount(s.db, key);
      if (!account) throw new Error('unknown account');
      s.silentFailures.set(account.homeAccountId, { error, left: times });
    },
    failInteractive(error, times = 1) {
      s.interactiveFailure.error = error;
      s.interactiveFailure.left = times;
    },
    failBackfills(error, times = 1) {
      backfillFailure.error = error;
      backfillFailure.left = times;
    },
    credentialExists: (key) => microsoftCacheExists(s.stateDir, key),
    settled,
    relaunch: () => {
      runs.abortAll();
      return launch(s);
    },
    async dispose() {
      runs.abortAll();
      await runs.settleAll();
      installDevFixtures(null);
      setMicrosoftConnectionForTests(null);
    },
  };
}
