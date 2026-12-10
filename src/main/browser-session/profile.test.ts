import { existsSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  assertBrowserProfilePath,
  browserProfileDir,
  deleteBrowserProfileIfUnused,
  ensureBrowserProfile,
} from './profile';

let userData: string;
beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'brief-browser-profile-'));
});
afterEach(() => rmSync(userData, { recursive: true, force: true }));

describe('browser profile directory', () => {
  it('is <userData>/browser-profile', () => {
    expect(browserProfileDir(userData)).toBe(join(userData, 'browser-profile'));
  });

  it.skipIf(process.platform === 'win32')('is created with mode 0700', async () => {
    const dir = await ensureBrowserProfile(userData);
    expect(dir).toBe(join(userData, 'browser-profile'));
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  it.skipIf(process.platform === 'win32')('tightens an existing directory to mode 0700', async () => {
    const dir = await ensureBrowserProfile(userData);
    const { chmodSync } = await import('node:fs');
    chmodSync(dir, 0o755);
    await ensureBrowserProfile(userData);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  it('accepts only the Brief-owned profile path', () => {
    expect(() => assertBrowserProfilePath(join(userData, 'browser-profile'), userData)).not.toThrow();
    expect(() =>
      assertBrowserProfilePath(join(userData, 'browser-profile', '..', 'browser-profile'), userData),
    ).not.toThrow();
  });

  it('refuses a path outside the Brief-owned profile', () => {
    expect(() => assertBrowserProfilePath(userData, userData)).toThrow(/browser profile/);
    expect(() => assertBrowserProfilePath(join(userData, 'browser-profile', 'Default'), userData)).toThrow();
    expect(() => assertBrowserProfilePath(join(tmpdir(), 'elsewhere'), userData)).toThrow();
  });

  it("refuses the user's own Chrome folders", () => {
    // Spec: scenario "The user's own browser is not touched".
    for (const own of [
      join(homedir(), 'Library', 'Application Support', 'Google', 'Chrome'),
      join(homedir(), 'Library', 'Application Support', 'Google', 'Chrome', 'Default'),
      join(homedir(), 'AppData', 'Local', 'Google', 'Chrome', 'User Data'),
    ])
      expect(() => assertBrowserProfilePath(own, userData)).toThrow();
  });

  it('keeps the directory while 1 account is connected and deletes it with 0', async () => {
    const dir = await ensureBrowserProfile(userData);
    writeFileSync(join(dir, 'Local State'), '{}');
    expect(await deleteBrowserProfileIfUnused(userData, 1)).toBe(false);
    expect(existsSync(join(dir, 'Local State'))).toBe(true);
    expect(await deleteBrowserProfileIfUnused(userData, 0)).toBe(true);
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(userData)).toBe(true);
  });

  it('reports false when there is no directory to delete', async () => {
    expect(await deleteBrowserProfileIfUnused(userData, 0)).toBe(false);
  });

  it('refuses a linked browser directory for launch and cleanup', async () => {
    const target = mkdtempSync(join(userData, 'target-'));
    symlinkSync(target, browserProfileDir(userData), 'junction');
    await expect(ensureBrowserProfile(userData)).rejects.toThrow(/browser profile/);
    await expect(deleteBrowserProfileIfUnused(userData, 0)).rejects.toThrow(/browser profile/);
    expect(existsSync(target)).toBe(true);
  });
});
