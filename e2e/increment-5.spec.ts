/**
 * The Ask surface in the preload, and no AI answer in Search.
 *
 *   1. The preload exposes the tool-driven Ask IPC, not `brief:askAi` (D53)
 *      nor the review step (mcp-tool-ask).
 *   2. Search shows no AI Mode card, in the dropdown or on /search?ai=1: the
 *      LLM answer belongs to Ask and its own /ask route (D19). The answer itself
 *      is not exercised here (`stream()` has no stub, D57);
 *      e2e/qa-real-llm.spec.ts covers it on real models.
 *   3. Console error budget: zero across all visited routes.
 *
 * Briefs, which this spec once covered, were retired (refactor-reliability-foundation).
 */

import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let app: ElectronApplication;
let window: Page;
let userDataDir: string;
const consoleErrors: string[] = [];

test.beforeAll(async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'brief-e2e-i5-'));
  app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    env: { ...process.env },
    timeout: 30_000,
  });
  window = await app.firstWindow();
  window.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  window.on('pageerror', (err) => consoleErrors.push(String(err)));
  await window.waitForLoadState('domcontentloaded');
  await window.waitForFunction(
    () => {
      // The Ask IPC replaced `brief:askAi`, probed here before (D53), so a
      // boot that came up without the Ask surface waits out this timeout.
      const w = window as unknown as {
        brief?: { getContact?: unknown; askSend?: unknown };
      };
      return Boolean(w.brief && typeof w.brief.getContact === 'function' && typeof w.brief.askSend === 'function');
    },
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

async function navigateHash(hash: string): Promise<void> {
  await window.evaluate((h) => {
    location.hash = h;
  }, hash);
  await window.waitForTimeout(60);
}

test('the preload exposes the tool-driven Ask IPC, not askAi (D53) nor the review step (mcp-tool-ask)', async () => {
  const surface = await window.evaluate(() => {
    const brief = (window as unknown as { brief: Record<string, unknown> }).brief;
    const kind = (name: string): string => typeof brief[name];
    return {
      askAi: kind('askAi'),
      askRetrieve: kind('askRetrieve'),
      interpretQuery: kind('interpretQuery'),
      askSend: kind('askSend'),
      onChatTool: kind('onChatTool'),
      askCancel: kind('askCancel'),
      getChat: kind('getChat'),
      listChats: kind('listChats'),
    };
  });
  expect(surface).toEqual({
    askAi: 'undefined',
    askRetrieve: 'undefined',
    interpretQuery: 'undefined',
    askSend: 'function',
    onChatTool: 'function',
    askCancel: 'function',
    getChat: 'function',
    listChats: 'function',
  });
});

test('search shows no AI Mode card, in the dropdown or on /search?ai=1', async () => {
  // The dropdown opens on every page but /search. Search runs as you type.
  await navigateHash('#/contacts');
  await window.waitForSelector('input.search-bar__input', { timeout: 5_000 });
  await window.fill('input.search-bar__input', 'anna');
  await window.waitForSelector('.search-bar__dropdown .search-panel', { timeout: 5_000 });
  await expect(window.locator('[data-testid="ai-mode-card"]')).toHaveCount(0);

  await navigateHash('#/search?q=anna&ai=1');
  await window.waitForSelector('.search-panel--full', { timeout: 5_000 });
  await expect(window.locator('[data-testid^="ai-mode"]')).toHaveCount(0);
});

test('console error budget: zero across all visited routes', () => {
  expect(consoleErrors).toEqual([]);
});
