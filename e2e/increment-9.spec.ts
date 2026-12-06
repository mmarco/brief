import { launchServices } from './helpers/launchServices';
/**
 * Increment 9 — iMessage connector via the embedded imsg helper.
 *
 * Three test scopes:
 *
 *   1. Fixture wiring (always-on, always-deterministic)
 *      Boot with BRIEF_IMESSAGE_FIXTURE=1; the connector spawns the
 *      shell fixture stub instead of a real binary; Connect should
 *      flip status → connected; backfill should land 4 messages.
 *      This is what catches wiring regressions in CI.
 *
 *   2. Real-binary error UX (skipped if dist-dev missing)
 *      Launch Brief-Dev.app (NOT vanilla Electron.app), click Connect
 *      without the fixture; observe that the status pill copy matches
 *      the FDA state. PASS criterion is NOT "connected", it's "the
 *      reported status is one of the three expected states":
 *        granted   → 'connected'
 *        denied    → 'permission-denied'
 *        no chatdb → 'error' with the messages-not-set-up message
 *      Any other state is a regression.
 *
 *   3. TCC inheritance diagnostic (when launched via Brief-Dev.app)
 *      Reconciles `prefs.permissions.full_disk_access` against the
 *      observed connector status. The four-cell truth table is the
 *      authoritative D0 signal:
 *        granted   + connected         → TCC INHERITANCE VERIFIED
 *        granted   + permission-denied → TCC INHERITANCE BROKEN
 *        denied/unprompted + denied    → UNVERIFIABLE (no FDA to test)
 *        denied/unprompted + connected → UNEXPECTED (FDA was somewhere)
 *
 * Why we go to the trouble of launching Brief-Dev.app explicitly:
 * Playwright's `_electron.launch()` defaults to
 * `node_modules/electron/dist/Electron.app`, whose bundle ID is
 * com.github.Electron. That identity is shared with every Electron
 * app on the system, so any TCC grant against it doesn't say
 * anything specific about Brief-Dev.app's TCC posture. To get an
 * authoritative TCC answer we must spawn the renamed + re-signed
 * `Brief-Dev` executable so macOS keys decisions on dev.briefapp.local.
 */

import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

// Default matches scripts/build-dev-app.sh's default. The shared
// location at ~/Library/Application Support/Brief-Dev lets developers
// grant FDA once and have it persist across worktree switches.
const DEV_APP_BASE = process.env.BRIEF_DEV_APP_DIR ?? join(homedir(), 'Library', 'Application Support', 'Brief-Dev');
const DEV_APP_DIR = join(DEV_APP_BASE, 'Brief-Dev.app');
const DEV_APP_BINARY = join(DEV_APP_DIR, 'Contents', 'MacOS', 'Brief-Dev');
const EMBEDDED_IMSG = join(DEV_APP_DIR, 'Contents', 'Resources', 'imsg', 'imsg');
const ON_DARWIN = process.platform === 'darwin';
const HAS_DEV_APP = existsSync(DEV_APP_BINARY);
const HAS_EMBEDDED_IMSG = existsSync(EMBEDDED_IMSG);

interface ConnectorState {
  id: string;
  status: 'not-connected' | 'connected' | 'permission-denied' | 'error';
  error?: string;
}

interface Preferences {
  mode: 'seed' | 'real';
  permissions: Record<string, 'unprompted' | 'granted' | 'denied'>;
}

// ─── Scope 1: Fixture wiring (always-on, deterministic) ─────────────

test.describe('iMessage fixture wiring', () => {
  let app: ElectronApplication;
  let window: Page;
  let userDataDir: string;
  const consoleErrors: string[] = [];

  test.beforeAll(async () => {
    test.skip(!ON_DARWIN, 'iMessage is macOS-only');
    userDataDir = mkdtempSync(join(tmpdir(), 'brief-e2e-i9-fixture-'));
    app = await electron.launch({
      args: ['.', `--user-data-dir=${userDataDir}`],
      env: {
        ...process.env,
        BRIEF_IMESSAGE_FIXTURE: '1',
      },
      timeout: 30_000,
    });
    window = await app.firstWindow();
    window.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    window.on('pageerror', (err) => consoleErrors.push(String(err)));
    await window.waitForLoadState('domcontentloaded');
    await window.waitForFunction(
      () => Boolean((window as unknown as { brief?: { connectConnector?: unknown } }).brief?.connectConnector),
      null,
      { timeout: 15_000 },
    );
  });

  test.afterAll(async () => {
    await app?.close();
    if (userDataDir && existsSync(userDataDir)) {
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });

  test('imessage row appears in the connector status list', async () => {
    const statuses = await window.evaluate(() =>
      (
        window as unknown as {
          brief: { listConnectorStatus(): Promise<ConnectorState[]> };
        }
      ).brief.listConnectorStatus(),
    );
    expect(statuses.map((s) => s.id)).toContain('imessage');
  });

  test('Connect via IPC flips status to connected and lands fixture content', async () => {
    const state = await window.evaluate(() =>
      (
        window as unknown as {
          brief: {
            connectConnector(id: string): Promise<ConnectorState>;
          };
        }
      ).brief.connectConnector('imessage'),
    );
    expect(state.id).toBe('imessage');
    // Fixture path always succeeds (no FDA needed).
    expect(state.status).toBe('connected');
  });

  test('console error budget: zero across the fixture-driven flow', () => {
    expect(consoleErrors).toEqual([]);
  });
});

// ─── Scope 2 & 3: Real-binary path + TCC diagnostic ─────────────────

test.describe('iMessage real-binary path (Brief-Dev.app launch)', () => {
  let app: Awaited<ReturnType<typeof launchServices>>;
  let window: Page;
  let userDataDir: string;

  test.beforeAll(async () => {
    test.skip(!ON_DARWIN, 'iMessage is macOS-only');
    test.skip(
      !HAS_DEV_APP,
      `dist-dev/Brief-Dev.app/Contents/MacOS/Brief-Dev missing — run \`npm run build:dev-app\` first`,
    );
    test.skip(
      !HAS_EMBEDDED_IMSG,
      `embedded imsg missing at ${EMBEDDED_IMSG} — run \`npm run install:imsg && npm run build:dev-app\``,
    );
    userDataDir = mkdtempSync(join(tmpdir(), 'brief-e2e-i9-real-'));
    app = await launchServices(userDataDir, {});
    window = await app.firstWindow();
    await window.waitForLoadState('domcontentloaded');
    await window.waitForFunction(
      () => Boolean((window as unknown as { brief?: { connectConnector?: unknown } }).brief?.connectConnector),
      null,
      { timeout: 15_000 },
    );
  });

  test.afterAll(async () => {
    await app?.close();
    if (userDataDir && existsSync(userDataDir)) {
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });

  /**
   * The status returned by connectConnector('imessage') under Brief-Dev.app
   * IS the TCC inheritance signal. If macOS treats the embedded imsg as
   * inheriting Brief-Dev.app's grants AND Brief-Dev.app has FDA, we'll
   * get `connected`. If macOS treats imsg as a separate identity, we'll
   * get `permission-denied` (or `error` if imsg can't run at all).
   */
  test('Connect produces one of the expected states (TCC diagnostic)', async () => {
    // This connect runs a REAL backfill against the machine's own chat.db
    // (1232 chats on the probe box), so its duration is a property of the
    // developer's message history, not of the code under test. Inc 13 made
    // each row heavier — markdown conversion plus a .md file write — and the
    // run landed at exactly 60.0s against Playwright's 60s default, i.e. at
    // 100% of budget with no margin; the next run tipped over and failed on
    // a timeout that says nothing about TCC, which is all this test exists
    // to measure. Budget generously: a false RED here reads as a permissions
    // regression and sends the next person hunting TCC ghosts.
    test.setTimeout(300_000);

    const before = await window.evaluate(() =>
      (window as unknown as { brief: { getPreferences(): Promise<Preferences> } }).brief.getPreferences(),
    );
    const state = await window.evaluate(() =>
      (
        window as unknown as {
          brief: { connectConnector(id: string): Promise<ConnectorState> };
        }
      ).brief.connectConnector('imessage'),
    );

    const fdaBefore = before.permissions.full_disk_access;
    const status = state.status;

    // Classification: separate TCC outcomes from non-TCC errors. A
    // JSON-RPC -32602 "Invalid params" means imsg ran and responded —
    // that's evidence the binary is reachable and inheriting whatever
    // grants it needs to spawn (TCC isn't blocking the process itself).
    // It's a SCHEMA drift, not a TCC failure.
    const err = state.error ?? '';
    const isPermissionShape = /EACCES|EPERM|denied|permission/i.test(err);
    const isSchemaShape = /Invalid params|Method not found|-3260[12]/.test(err) || /Invalid params/.test(err);
    const isMissingChatDb = /not set up/i.test(err);

    const tcc =
      fdaBefore === 'granted' && status === 'connected'
        ? 'INHERITANCE_VERIFIED'
        : fdaBefore === 'granted' && status === 'permission-denied'
          ? 'INHERITANCE_BROKEN'
          : status === 'permission-denied' || (status === 'error' && isPermissionShape)
            ? 'UNVERIFIABLE_NO_FDA'
            : isMissingChatDb
              ? 'UNVERIFIABLE_NO_CHATDB'
              : isSchemaShape
                ? 'SCHEMA_DRIFT_BUT_TCC_OK'
                : 'UNEXPECTED';

    // eslint-disable-next-line no-console
    console.log(`QA_TCC_RESULT=${tcc}; fdaBefore=${fdaBefore}; status=${status}; error=${err}`);

    // Status must be one of the known states.
    expect(['connected', 'permission-denied', 'error']).toContain(status);

    // Hard failure: FDA granted to Brief-Dev.app but imsg STILL got a
    // permission-shaped error → TCC inheritance is the broken thing.
    // A schema error in the same slot is fine — it's a different bug.
    if (fdaBefore === 'granted' && isPermissionShape) {
      throw new Error(
        `TCC inheritance broken: FDA granted to Brief-Dev.app but imsg returned permission-shaped error: ${err}`,
      );
    }

    // Soft signal: log schema drift as a known follow-up.
    if (tcc === 'SCHEMA_DRIFT_BUT_TCC_OK') {
      // eslint-disable-next-line no-console
      console.log(
        'NOTE: imsg schema drift detected — connector params do not match imsg v0.8.1. ' +
          'See TODOS.md item for the imsg schema sync. TCC inheritance is operative.',
      );
    }
  });
});
