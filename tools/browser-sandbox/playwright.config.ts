import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: 'browser.spec.ts',
  workers: 1,
  timeout: 30000,
  reporter: 'list',
  use: { ...(process.platform === 'win32' ? { channel: 'msedge' } : {}), viewport: { width: 1440, height: 960 } },
});
