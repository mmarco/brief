import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchServices } from './helpers/launchServices';
import { openSettings } from './helpers/settings';

test('fixture setup recovers unavailable connector status through Retry before connecting', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'brief-settings-readiness-'));
  const app = await launchServices(profile, {
    ...process.env,
    BRIEF_WHATSAPP_FIXTURE: '1',
    BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })
        ._invokeHandlers;
      const original = handlers.get('brief:listConnectorStatus')!;
      const state = globalThis as unknown as { releaseConnectorStatus: boolean };
      state.releaseConnectorStatus = false;
      ipcMain.removeHandler('brief:listConnectorStatus');
      ipcMain.handle('brief:listConnectorStatus', (...args) => {
        if (!state.releaseConnectorStatus) throw new Error('Test-controlled worker startup');
        return original(...args);
      });
    });
    // The helper must keep waiting while the real UI disables connection. A bridge
    // alone is not readiness, and recovery must never retry a provider write.
    const opening = openSettings(page, 'whatsapp', { readyAction: 'add-whatsapp-account' });
    await expect(page.getByTestId('connector-status-availability')).toContainText('unavailable');
    await expect(page.getByTestId('add-whatsapp-account')).toBeDisabled();
    await app.evaluate(() => {
      (globalThis as unknown as { releaseConnectorStatus: boolean }).releaseConnectorStatus = true;
    });
    await opening;
    await expect(page.getByTestId('add-whatsapp-account')).toBeEnabled();
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
