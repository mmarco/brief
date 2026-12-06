/**
 * Test-only: Slack in main wired as src/main/index.ts wires it, with a fake
 * sign-in window, the identity cipher, the in-process slacrawl fake
 * (fakeSlacrawl) for main's own helper runs and the real driver in process
 * for the worker's. The caller mocks `electron` (app.getPath → `userData`).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';
import { open, type Db } from '../../../../db/index';
import { fakeSlacrawl } from '../../../../connectors/slack/test-fixtures';
import type { SlacrawlSpawnFn } from '../../../../connectors/slack/slacrawl-client';
import type { ConnectorState } from '../../../../shared/web/types';
import type { SlackSignInEvent } from '../../../../shared/web/slack';
import { createConnectorStatusNotifier, createConnectorStatusSetter } from '../../../connectorStatusNotifier';
import type { BackfillSpec } from '../../../workers/backfill-protocol';
import { runSlackSpec } from '../../../slackSourceDriver';
import { throttledReporter, withRunActivity } from '../../../../shared/node/runActivity';
import { ImportProgressStore } from '../../../importProgressStore';
import { RunSlots } from '../../runSlots';
import type { SourceContext } from '../../context';
import { createSlackSource, type SlackSourceDeps } from '../module';
import { identitySlackCipher, type SlackCipher } from '../credential';
import { isRedeemPage, type SignInSurface } from '../signIn';
import type { WebAuth, WebAuthResult } from '../webAuth';

/**
 * A session whose parts are easy to find anywhere they must not be. The
 * fixture accepts any token starting `xoxc-fixture`.
 */
export const SECRET_SESSION = { token: 'xoxc-fixture-SECRETTOKEN-7f3a19', cookie: 'xoxd-SECRETCOOKIE-91bc44' } as const;
export const SECRET_PARTS = ['SECRETTOKEN', 'SECRETCOOKIE'] as const;

/** What the fake window does once Slack's page is loaded. */
export type WindowBehaviour = 'sign-in' | 'user-closes' | 'wait';

/** The key of the fake sheet's hand-off: easy to find anywhere it must not be. */
export const SECRET_HANDOFF_KEY = 'k-SECRETKEY-55';

/** macOS's sign-in sheet, faked: records what it was asked and resolves with `next` (or waits, for 'pending'). */
export interface FakeWebAuth extends WebAuth {
  started: Array<Parameters<WebAuth['start']>[0]>;
  cancelled: number;
  /** False: the binding did not load (deps.webAuth() is null). */
  available: boolean;
  next: WebAuthResult | 'pending';
  /** Settle a 'pending' start. */
  resolve(result: WebAuthResult): void;
}

export interface FakeSignInWindow {
  /** False for the hidden window that redeems a browser hand-off. */
  shown: boolean;
  loads: string[];
  pasted: string[];
  closedByBrief: boolean;
  /** Slack's web client opens for `team` (the user finished signing in). */
  signIn(team?: string): void;
  userCloses(): void;
}

export interface SlackHarness {
  /** Brief's clock (main and the driver); the fixture's corpus stays anchored at the harness's `now`. */
  clock: { now: number };
  source: ReturnType<typeof createSlackSource>;
  deps: SlackSourceDeps;
  db: Db;
  ctx: SourceContext;
  runs: RunSlots;
  /** Fixture knobs every helper run sees (SLACRAWL_STUB_SCENARIO, SLACRAWL_STUB_ACCOUNT, …). */
  env: Record<string, string>;
  /** Every helper process main or the driver started, with its arguments and environment. */
  helperCalls: Array<{ args: string[]; env: NodeJS.ProcessEnv }>;
  backfill: ReturnType<typeof vi.fn>;
  events: SlackSignInEvent[];
  windows: FakeSignInWindow[];
  /** What the next sign-in window does, and the team and session Slack's page holds. */
  behaviour: {
    next: WindowBehaviour;
    team: string;
    session: { token: string; cookie: string };
    /** What Slack answers when the hidden window redeems a browser hand-off; `silent` never answers. */
    handoff: 'accepted' | 'refused' | 'silent';
  };
  webAuth: FakeWebAuth;
  cipher: { current: SlackCipher | null };
  proxy: { current: string | undefined };
  openWindow: ReturnType<typeof vi.fn>;
  storesRoot: string;
  rows(): ReadonlyArray<readonly [string, string, string | null]>;
  idle(): Promise<void>;
  count(sql: string, ...args: unknown[]): number;
  dispose(): void;
}

export function slackHarness(o: { userData: string; now: number }): SlackHarness {
  const root = mkdtempSync(join(tmpdir(), 'brief-slack-module-'));
  const db: Db = open(join(root, 'brief.db'));
  const env: Record<string, string> = { SLACRAWL_STUB_NOW: String(o.now) };
  /** Brief's clock for main and the driver; tests move it (the fixture's corpus stays anchored at `o.now`). */
  const clock = { now: o.now };
  const helperCalls: Array<{ args: string[]; env: NodeJS.ProcessEnv }> = [];
  const spawnFn: SlacrawlSpawnFn = (file, args, options) => {
    helperCalls.push({ args: [...args], env: { ...(options.env ?? {}) } });
    return fakeSlacrawl({ ...env }).spawnFn(file, args, options);
  };
  const connectorStatus = new Map<string, ConnectorState>();
  const statusChanged = vi.fn();
  const importProgress = new ImportProgressStore();
  const backfill = vi.fn(async (spec: BackfillSpec, signal?: AbortSignal) => {
    if (spec.kind !== 'slack') throw new Error('unexpected spec');
    // As main does, the run's progress reaches the store; unthrottled here, so tests see every note.
    const report = throttledReporter((imports) => {
      if (imports) importProgress.report('slack', spec.sourceAccount.id, imports);
    }, 0);
    try {
      return await withRunActivity(report, () =>
        runSlackSpec(db, spec, {
          signal: signal ?? new AbortController().signal,
          region: 'US',
          filesRoot: join(o.userData, 'source-files', 'slack'),
          emojiRoot: join(o.userData, 'slack-emoji'),
          // The pace's waits (D119) return at once: tests move the clock themselves.
          spawnFn,
          now: () => clock.now,
          sleep: async () => {},
        }),
      );
    } finally {
      report.flush();
    }
  });
  const runs = new RunSlots();
  const ctx: SourceContext = {
    get db() {
      return db;
    },
    importProgress,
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
    statusChanged,
  };
  const events: SlackSignInEvent[] = [];
  const windows: FakeSignInWindow[] = [];
  const behaviour: SlackHarness['behaviour'] = {
    handoff: 'accepted',
    next: 'sign-in',
    team: 'T0FIXTURE',
    session: { ...SECRET_SESSION },
  };
  const cipher: { current: SlackCipher | null } = { current: identitySlackCipher };
  const proxy: { current: string | undefined } = { current: undefined };
  let settlePending: ((r: WebAuthResult) => void) | null = null;
  const webAuth: FakeWebAuth = {
    started: [],
    cancelled: 0,
    available: true,
    next: { kind: 'callback', url: `slack://T0FIXTURE/magic-login/${SECRET_HANDOFF_KEY}?id=1` },
    start(o) {
      webAuth.started.push(o);
      if (webAuth.next !== 'pending') return Promise.resolve(webAuth.next);
      return new Promise<WebAuthResult>((resolve) => {
        settlePending = resolve;
      });
    },
    cancel() {
      webAuth.cancelled++;
    },
    resolve(result) {
      settlePending?.(result);
      settlePending = null;
    },
  };
  const openWindow = vi.fn((o: { show?: boolean } = {}) => {
    let navigate: (url: string) => void = () => {};
    let closed: () => void = () => {};
    let localConfig: string | null = null;
    const w: FakeSignInWindow = {
      shown: o.show ?? true,
      loads: [],
      pasted: [],
      closedByBrief: false,
      signIn(team = behaviour.team) {
        localConfig = JSON.stringify({ teams: { [team]: { id: team, token: behaviour.session.token } } });
        navigate(`https://app.slack.com/client/${team}/C1`);
      },
      userCloses: () => closed(),
    };
    const mode = behaviour.next;
    const surface: SignInSurface = {
      load: (url) => {
        w.loads.push(url);
        // The redeem page answers at once; the client it then opens behaves as `mode` says.
        if (isRedeemPage(url)) {
          if (behaviour.handoff !== 'silent') setTimeout(() => navigate(url), 0);
          return;
        }
        if (mode === 'sign-in') setTimeout(() => w.signIn(), 0);
        if (mode === 'user-closes') setTimeout(() => w.userCloses(), 0);
      },
      onNavigate: (l) => {
        navigate = l;
      },
      cookie: async (name) => (name === 'd' && localConfig ? behaviour.session.cookie : null),
      localConfig: async () => localConfig,
      pageText: async () =>
        behaviour.handoff === 'accepted'
          ? `{"ok":true,"token_results":{"z-app-${behaviour.team}-${SECRET_HANDOFF_KEY}":{"ok":true}}}`
          : '{"ok":false,"error":"invalid_magic_token"}',
      close: () => {
        w.closedByBrief = true;
      },
      onClosed: (l) => {
        closed = l;
      },
    };
    windows.push(w);
    return {
      surface,
      navigate: (url: string) => {
        w.pasted.push(url);
      },
    };
  });
  const storesRoot = join(root, 'slack', 'stores');
  const deps: SlackSourceDeps = {
    sendSignIn: (e) => events.push(e),
    openWindow,
    webAuth: () => (webAuth.available ? webAuth : null),
    webAuthAnchor: () => undefined,
    redeemTimeoutMs: 300,
    cipher: () => cipher.current,
    resolveProxy: async () => proxy.current,
    spawnFn,
    storesRoot: () => storesRoot,
    binaryPath: () => '/fake/slacrawl',
    now: () => clock.now,
  };
  const source = createSlackSource(ctx, deps);
  const rows = () =>
    (source.module.statusExtras?.()?.accounts ?? []).map((r) => [r.key, r.state, r.message ?? null] as const);
  /** Wait until no Slack run (check, downloads, sign-in) is in flight. */
  const idle = async (): Promise<void> => {
    for (let i = 0; i < 300 && runs.keys('slack:').length; i++) await new Promise((r) => setTimeout(r, 10));
  };
  const count = (sql: string, ...args: unknown[]): number => (db.prepare(sql).get(...args) as { n: number }).n;
  const dispose = (): void => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  };
  return {
    clock,
    source,
    deps,
    db,
    env,
    helperCalls,
    backfill,
    runs,
    events,
    windows,
    behaviour,
    webAuth,
    cipher,
    proxy,
    openWindow,
    storesRoot,
    rows,
    idle,
    count,
    dispose,
    ctx,
  };
}
