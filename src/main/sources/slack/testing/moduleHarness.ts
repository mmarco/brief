/**
 * Test-only: Slack in main wired as src/main/runtime.ts wires it, with a fake browser port (sign-in, run spec and page
 * state of each workspace) and the real driver in process for the worker's runs, over a fake workspace source of each
 * account (src/connectors/slack/testing/fakeWorkspaceSource.ts). The caller mocks `electron` (app.getPath →
 * `userData`).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';
import { open, type Db } from '../../../../db/index';
import {
  createFakeWorkspaceSource,
  fakeSlackUser,
  type FakeSlackWorkspace,
} from '../../../../connectors/slack/testing/fakeWorkspaceSource';
import type { SlackWorkspaceSource } from '../../../../connectors/slack/workspace-source';
import { parseSlackAccountKey, slackAccountKey } from '../../../../db/slack/slackAccounts';
import type { BrowserAccountState } from '../../../../shared/web/browserSession';
import type { ConnectorState } from '../../../../shared/web/types';
import type { SlackSignInEvent } from '../../../../shared/web/slack';
import { PROVIDER_ORIGINS } from '../../../../shared/node/browser-session/providerOrigins';
import type { BrowserSignInRequest, BrowserSignInResult } from '../../../browser-session/signIn';
import { createConnectorStatusNotifier, createConnectorStatusSetter } from '../../../connectorStatusNotifier';
import type { BackfillSpec } from '../../../workers/backfill-protocol';
import { runSlackSpec } from '../../../slackSourceDriver';
import { throttledReporter, withRunActivity } from '../../../../shared/node/runActivity';
import { ImportProgressStore } from '../../../importProgressStore';
import { RunSlots } from '../../runSlots';
import type { SourceContext } from '../../context';
import { createSlackSource, type SlackSourceDeps } from '../module';

/** The workspace `T0001` of the user `U0001`. */
export const ACME_KEY = slackAccountKey('T0001', 'U0001');

/** The signed-in result of the visible window for a workspace and user. */
export function signedIn(
  team = 'T0001',
  user = 'U0001',
  label = 'Acme',
): Extract<BrowserSignInResult, { kind: 'signed-in' }> {
  return {
    kind: 'signed-in',
    identity: { provider: 'slack', accountKey: slackAccountKey(team, user), label, tenant: null },
  };
}

/** A small workspace: #general with 2 messages and a DM with Ana with 1, as Slack holds them. */
export function fakeWorkspace(team: string, user: string, now: number): FakeSlackWorkspace {
  const ts = (ageSeconds: number) => `${Math.floor(now / 1000) - ageSeconds}.000100`;
  return {
    self: {
      team_id: team,
      team_name: 'Acme',
      team_domain: 'acme',
      team_url: 'https://acme.slack.com/',
      enterprise_id: '',
      user_id: user,
      user_name: 'me',
    },
    conversations: [
      { id: 'C1001', kind: 'channel', name: 'general' },
      { id: 'D1001', kind: 'im', name: '', dmUser: 'U0002' },
    ],
    messages: {
      C1001: [
        { ts: ts(7200), user: 'U0002', text: 'Welcome' },
        { ts: ts(3600), user, text: 'Thanks' },
      ],
      D1001: [{ ts: ts(1800), user: 'U0002', text: 'Lunch?' }],
    },
    users: [fakeSlackUser(user, 'Me', team), fakeSlackUser('U0002', 'Ana Costa', team)],
  };
}

export interface SlackHarness {
  /** Brief's clock (main and the driver). */
  clock: { now: number };
  source: ReturnType<typeof createSlackSource>;
  deps: SlackSourceDeps;
  db: Db;
  ctx: SourceContext;
  runs: RunSlots;
  backfill: ReturnType<typeof vi.fn>;
  events: SlackSignInEvent[];
  /** The fake browser: what the next sign-in answers, each sign-in request, and each workspace's page state. */
  browser: {
    next: (request: BrowserSignInRequest) => BrowserSignInResult;
    requests: BrowserSignInRequest[];
    states: Map<string, BrowserAccountState>;
  };
  /** The fake workspace source of each account, as the worker holds it across runs. */
  sources: Map<string, ReturnType<typeof createFakeWorkspaceSource>>;
  storesRoot: string;
  rows(): ReadonlyArray<readonly [string, string, string | null]>;
  idle(): Promise<void>;
  count(sql: string, ...args: unknown[]): number;
  dispose(): void;
}

export function slackHarness(o: { userData: string; now: number }): SlackHarness {
  const root = mkdtempSync(join(tmpdir(), 'brief-slack-module-'));
  const db: Db = open(join(root, 'brief.db'));
  /** Brief's clock for main and the driver; tests move it. */
  const clock = { now: o.now };
  const sources = new Map<string, ReturnType<typeof createFakeWorkspaceSource>>();
  const sourceFor = (account: { id: string; key: string }): SlackWorkspaceSource => {
    let held = sources.get(account.id);
    if (!held) {
      const ids = parseSlackAccountKey(account.key)!;
      held = createFakeWorkspaceSource(fakeWorkspace(ids.teamId, ids.userId, o.now));
      sources.set(account.id, held);
    }
    return held.source;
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
          now: () => clock.now,
          sleep: async () => {},
          workspaceSource: sourceFor(spec.sourceAccount),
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
  const browser: SlackHarness['browser'] = {
    next: () => signedIn(),
    requests: [],
    states: new Map(),
  };
  const storesRoot = join(root, 'slack', 'stores');
  const deps: SlackSourceDeps = {
    sendSignIn: (e) => events.push(e),
    storesRoot: () => storesRoot,
    now: () => clock.now,
    browser: {
      signIn: async (request) => {
        browser.requests.push(request);
        const result = browser.next(request);
        if (result.kind === 'signed-in') browser.states.set(result.identity.accountKey, 'connected');
        return result;
      },
      spec: async (accountKey) => ({
        endpoint: 'ws://127.0.0.1:1/devtools/browser/x',
        account: { provider: 'slack', accountKey },
        origins: PROVIDER_ORIGINS.slack,
      }),
      state: (accountKey) => browser.states.get(accountKey) ?? null,
    },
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
    ctx,
    runs,
    backfill,
    events,
    browser,
    sources,
    storesRoot,
    rows,
    idle,
    count,
    dispose,
  };
}
