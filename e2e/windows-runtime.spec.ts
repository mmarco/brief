import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestProfile, launchBriefForTest } from './helpers/platformLaunch';
import { planTestLaunch } from './helpers/launchPlan';
import { startOwnedProcess } from '../src/shared/node/ownedProcess';
test.skip(process.platform !== 'win32', 'Actual Windows crypto and lifecycle acceptance');
test('Windows async safeStorage survives restart, refuses corrupt data and leaves no plaintext log', async () => {
  const owned = createTestProfile();
  const secret = 'brief-runtime-dummy-secret-never-a-real-token';
  let app = await launchBriefForTest({ profileDir: owned.profileDir, fixtureEnv: {} });
  try {
    await app.firstWindow();
    const first = await app.evaluate(async ({ app, safeStorage }, value) => {
      const fs = process.getBuiltinModule('fs')!,
        path = process.getBuiltinModule('path')!;
      const encrypted = await safeStorage.encryptStringAsync(value);
      fs.writeFileSync(path.join(app.getPath('userData'), 'runtime-private.bin'), encrypted, { mode: 0o600 });
      return {
        platform: process.platform,
        arch: process.arch,
        available: await safeStorage.isAsyncEncryptionAvailable(),
        plaintextOnDisk: encrypted.includes(Buffer.from(value)),
        pid: process.pid,
      };
    }, secret);
    expect(first).toMatchObject({ platform: 'win32', arch: 'arm64', available: true, plaintextOnDisk: false });
    await app.close();
    app = await launchBriefForTest({ profileDir: owned.profileDir, fixtureEnv: {} });
    const reopened = await app.evaluate(async ({ app, safeStorage }) => {
      const fs = process.getBuiltinModule('fs')!,
        path = process.getBuiltinModule('path')!;
      const file = path.join(app.getPath('userData'), 'runtime-private.bin');
      const decrypted = await safeStorage.decryptStringAsync(fs.readFileSync(file));
      let denied = false;
      try {
        await safeStorage.decryptStringAsync(Buffer.from('invalid-owned-ciphertext'));
      } catch {
        denied = true;
      }
      fs.unlinkSync(file);
      return {
        value: decrypted.result,
        denied,
        removed: !fs.existsSync(file),
        pid: process.pid,
        logs: app.getPath('logs'),
      };
    });
    expect(reopened.value).toBe(secret);
    expect(reopened.pid).not.toBe(first.pid);
    expect(reopened).toMatchObject({ denied: true, removed: true });
    expect(reopened.logs).toBe(join(owned.profileDir, 'logs'));
    const log = readFileSync(join(reopened.logs, 'main.log'), 'utf8');
    expect(log).not.toContain(secret);
    expect(log).not.toContain('[TCC]');
  } finally {
    await app.close();
    owned.cleanup();
  }
});
test('a second native launch of one owned profile exits while the primary remains responsive', async () => {
  const owned = createTestProfile(),
    app = await launchBriefForTest({ profileDir: owned.profileDir, fixtureEnv: {} });
  try {
    await app.firstWindow();
    const pid = await app.evaluate(() => process.pid);
    const plan = planTestLaunch({ profileDir: owned.profileDir, fixtureEnv: {}, platform: 'win32' });
    const secondary = startOwnedProcess({
      file: plan.file,
      args: plan.args.filter((arg) => !arg.startsWith('--remote-debugging-port=')),
      cwd: plan.cwd,
      env: plan.env,
      signal: AbortSignal.timeout(10000),
    });
    const result = await secondary.result;
    expect(result).toMatchObject({ code: 0, signal: null });
    expect(result.error).toBeUndefined();
    expect(await app.evaluate(() => process.pid)).toBe(pid);
  } finally {
    await app.close();
    owned.cleanup();
  }
});
test('Windows handles resume events and closing its last window settles the owned process', async () => {
  const owned = createTestProfile(),
    app = await launchBriefForTest({ profileDir: owned.profileDir, fixtureEnv: {} });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ powerMonitor }) => {
      powerMonitor.emit('suspend');
      powerMonitor.emit('resume');
    });
    await expect(page.locator('#root')).not.toBeEmpty();
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.close();
    });
    await app.close();
    owned.cleanup();
  } finally {
    await app.close();
    owned.cleanup();
  }
});
