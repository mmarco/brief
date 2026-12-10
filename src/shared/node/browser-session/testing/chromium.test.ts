import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { startTestChromium } from './chromium';

describe.skipIf(process.platform === 'win32')('startTestChromium', () => {
  it('ties the test Chromium to the test process with a DevTools pipe, so a stopped test run leaves no Chromium', async () => {
    const profileDir = mkdtempSync(join(tmpdir(), 'brief-test-chromium-'));
    const chromium = await startTestChromium({ profileDir });
    try {
      expect(chromium.process.spawnargs).toContain('--remote-debugging-pipe');
      expect(chromium.process.stdio[3]).not.toBeNull();
      expect(chromium.process.stdio[4]).not.toBeNull();
    } finally {
      await chromium.stop();
      rmSync(profileDir, { recursive: true, force: true });
    }
  }, 60_000);
});
