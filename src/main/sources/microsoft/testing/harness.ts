/**
 * Test-only: Outlook Mail in main wired as src/main/runtime.ts wires it, over an in-memory database. Microsoft's side
 * is the caller's browser port (`MicrosoftBrowserPort`). Every dispatch goes to `ctx.backfill`, a mock the caller
 * answers. The caller mocks `electron` (app.getPath → `userData`) and removes `userData` afterwards.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { vi } from 'vitest';
import { open, type Db } from '../../../../db/index';
import type { ConnectorState } from '../../../../shared/web/types';
import { createConnectorStatusNotifier, createConnectorStatusSetter } from '../../../connectorStatusNotifier';
import type { BackfillSpec, RunBackfillResult } from '../../../workers/backfill-protocol';
import { RunSlots } from '../../runSlots';
import type { SourceContext } from '../../context';
import type { SourceModule } from '../../module';
import { createOutlookMailSource, MICROSOFT_SIGN_IN_SLOT } from '../outlookMail';
import type { MicrosoftBrowserPort } from '../browserOutlook';

export interface OutlookHarnessOptions {
  userData: string;
  /** Main's browser session for Microsoft accounts (add-browser-session-sources 7.4). */
  browser: MicrosoftBrowserPort;
}

export interface OutlookHarness {
  db: Db;
  ctx: SourceContext;
  runs: RunSlots;
  outlook: ReturnType<typeof createOutlookMailSource>;
  module: SourceModule;
  /** Wait until no Outlook run (sign-in, import, files) is in flight; throws if one never ends. */
  settled(): Promise<void>;
  /** Quit and launch again: same profile and the same browser session, a fresh main. */
  relaunch(): OutlookHarness;
  dispose(): Promise<void>;
}

export function outlookHarness(o: OutlookHarnessOptions): OutlookHarness {
  mkdirSync(join(o.userData, 'connector-state'), { recursive: true });
  return launch(o, open(':memory:'));
}

function launch(o: OutlookHarnessOptions, db: Db): OutlookHarness {
  const backfill = vi.fn(async (_spec: BackfillSpec, _signal?: AbortSignal): Promise<RunBackfillResult> => ({
    batchesProcessed: 0,
    contactsSeen: 0,
    contentSeen: 0,
    durationMs: 0,
  }));
  const runs = new RunSlots();
  const connectorStatus = new Map<string, ConnectorState>();
  const ctx: SourceContext = {
    get db() {
      return db;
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
  const outlook = createOutlookMailSource(ctx, o.browser);
  const busy = (): boolean => runs.keys('outlook-mail:').length > 0 || runs.controller(MICROSOFT_SIGN_IN_SLOT) !== null;
  const settled = async (): Promise<void> => {
    for (let i = 0; i < 2000 && busy(); i++) await new Promise((r) => setTimeout(r, 10));
    if (busy()) throw new Error(`Outlook runs never settled: ${runs.keys().join(', ')}`);
  };
  return {
    db,
    ctx,
    runs,
    outlook,
    module: outlook.module,
    settled,
    relaunch: () => {
      runs.abortAll();
      return launch(o, db);
    },
    async dispose() {
      runs.abortAll();
      await runs.settleAll();
    },
  };
}
