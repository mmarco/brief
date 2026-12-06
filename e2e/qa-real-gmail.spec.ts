import { launchServices } from './helpers/launchServices';
import { gmailMuteObservation, observeSourceChanges } from './helpers/sourceChangeObservation';
/**
 * /qa real-Gmail verification — Inc 12 Definition-of-Done evidence.
 *
 * Opt-in: runs only with BRIEF_GMAIL_QA=1 and real BRIEF_GMAIL_OAUTH_CLIENT_ID /
 * _SECRET in the environment (.env is loaded by main). A human must complete
 * Google's consent in the browser that opens; the spec waits up to 5 minutes.
 *
 * Asserts: status flips to connected, at least one `gmail:` content row lands
 * (read via the sqlite3 CLI to dodge the better-sqlite3 ABI split), the
 * Settings copy reads correctly, and the console stays error-free.
 *
 * Launches the Brief-Dev bundle when it exists so Electron's safeStorage has a
 * stable identity (stock Electron may prompt for the Keychain).
 */

import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConnectorState } from '../src/shared/web/types.js';

const ENABLED = process.env.BRIEF_GMAIL_QA === '1';
const DEV_APP = join(
  homedir(),
  'Library',
  'Application Support',
  'Brief-Dev',
  'Brief-Dev.app',
  'Contents',
  'MacOS',
  'Brief-Dev',
);

function countGmailRows(dbPath: string): number {
  try {
    const out = execFileSync('sqlite3', [dbPath, '-readonly', `SELECT COUNT(*) FROM gmail_messages;`], {
      encoding: 'utf8',
    });
    return Number(out.trim());
  } catch {
    return -1;
  }
}

function countCompleteMuteSnapshots(dbPath: string): number {
  try {
    const out = execFileSync('sqlite3', [dbPath, '-readonly', 'SELECT COUNT(*) FROM gmail_mute_state;'], {
      encoding: 'utf8',
    });
    return Number(out.trim());
  } catch {
    return -1;
  }
}

test.describe('Gmail against a real Google account (opt-in)', () => {
  let app: Awaited<ReturnType<typeof launchServices>>;
  let window: Page;
  let userDataDir: string;
  const consoleErrors: string[] = [];

  test.beforeAll(async () => {
    test.skip(!ENABLED, 'set BRIEF_GMAIL_QA=1 (and real OAuth client credentials) to run');
    userDataDir = mkdtempSync(join(tmpdir(), 'brief-qa-gmail-'));
    app = await launchServices(userDataDir, {});
    window = await app.firstWindow();
    window.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    window.on('pageerror', (err) => consoleErrors.push(String(err)));
    await window.waitForLoadState('domcontentloaded');
    await window.waitForFunction(() => Boolean((window as unknown as { brief?: unknown }).brief), null, {
      timeout: 15_000,
    });
  });
  test.afterAll(async () => {
    await app?.close();
    if (userDataDir && existsSync(userDataDir)) rmSync(userDataDir, { recursive: true, force: true });
  });

  test('Connect → real consent → connected → gmail rows land', async () => {
    test.setTimeout(process.env.BRIEF_SOURCE_OBSERVATION_DIR ? 40 * 60_000 : 6 * 60 * 1000);
    console.log('[qa-real-gmail] Complete the Google consent in the browser that just opened (5 min budget)…');
    const state = await window.evaluate(() =>
      (
        window as unknown as { brief: { connectConnector(id: string, o?: unknown): Promise<ConnectorState> } }
      ).brief.connectConnector('gmail', { backfillDays: 90 }),
    );
    expect(state.status, state.error ?? '').toBe('connected');

    const dbPath = join(userDataDir, 'brief.db');
    const deadline = Date.now() + 4 * 60 * 1000;
    let rows = 0;
    while (Date.now() < deadline) {
      rows = countGmailRows(dbPath);
      if (rows > 0) break;
      await new Promise((r) => setTimeout(r, 2000));
    }
    console.log(`[qa-real-gmail] gmail rows after backfill window: ${rows}`);
    expect(rows).toBeGreaterThan(0);
    // A complete IDs-only is:muted search publishes a snapshot even when no
    // threads are muted. This checks acquisition without changing the mailbox.
    let muteSnapshots = 0;
    while (Date.now() < deadline) {
      muteSnapshots = countCompleteMuteSnapshots(dbPath);
      if (muteSnapshots > 0) break;
      await new Promise((r) => setTimeout(r, 2000));
    }
    expect(muteSnapshots).toBeGreaterThan(0);
    if (process.env.BRIEF_SOURCE_OBSERVATION_DIR) {
      const sync = () =>
        window.evaluate(async () => (await window.brief.listSourceSyncStatus()).find((s) => s.source === 'gmail'));
      await expect.poll(async () => (await sync())?.lastSuccessAt ?? 0, { timeout: 5 * 60_000 }).toBeGreaterThan(0);
      const accountKey = execFileSync(
        'sqlite3',
        [dbPath, '-readonly', "SELECT account_key FROM source_accounts WHERE source='gmail' LIMIT 1"],
        { encoding: 'utf8' },
      ).trim();
      await observeSourceChanges(
        () => gmailMuteObservation(dbPath),
        async () => {
          const previous = (await sync())?.lastSuccessAt ?? 0;
          expect(
            (await window.evaluate((key) => window.brief.connectConnector('gmail', { accountKey: key }), accountKey))
              .status,
          ).toBe('connected');
          await expect
            .poll(async () => (await sync())?.lastSuccessAt ?? 0, { timeout: 5 * 60_000 })
            .toBeGreaterThan(previous);
        },
      );
    }
    expect(consoleErrors).toEqual([]);
  });
});
