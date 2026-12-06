import { afterEach, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnOwned } from '../src/shared/node/ownedProcess';
import { waitForOwnedDebuggingPort } from '../e2e/helpers/windowsLaunch';

const roots: string[] = [];
const root = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-debug-port-'));
  roots.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

it.runIf(process.platform === 'win32')(
  'waits through an actual exclusive Windows writer before accepting its port',
  async () => {
    const dir = root(),
      file = join(dir, 'DevToolsActivePort'),
      ready = join(dir, 'ready'),
      release = join(dir, 'release');
    const script = join(dir, 'hold-port.ps1');
    writeFileSync(
      script,
      [
        'param([string]$PortFile,[string]$ReadyFile,[string]$ReleaseFile)',
        '$stream=[IO.File]::Open($PortFile,[IO.FileMode]::Create,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)',
        'try {',
        ' $bytes=[Text.Encoding]::UTF8.GetBytes("9222"+[char]10+"/devtools/test"); $stream.Write($bytes,0,$bytes.Length); $stream.Flush()',
        " [IO.File]::WriteAllText($ReadyFile,'ready')",
        ' $deadline=[datetime]::UtcNow.AddSeconds(10)',
        ' while(-not (Test-Path -LiteralPath $ReleaseFile) -and [datetime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 20 }',
        '} finally { $stream.Dispose() }',
      ].join('\n'),
    );
    const child = spawnOwned(
      process.env.PWSH_EXE ??
        join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-File', script, '-PortFile', file, '-ReadyFile', ready, '-ReleaseFile', release],
      { stdio: 'ignore', windowsHide: true },
    );
    let exited = false;
    const stopped = new Promise<void>((resolve) =>
      child.once('close', () => {
        exited = true;
        resolve();
      }),
    );
    try {
      await vi.waitFor(() => expect(existsSync(ready)).toBe(true), { timeout: 5000, interval: 20 });
      expect(() => readFileSync(file)).toThrow();
      const port = waitForOwnedDebuggingPort(file, { hasExited: () => false, timeoutMs: 2000 });
      writeFileSync(release, 'release');
      await expect(port).resolves.toBe(9222);
    } finally {
      writeFileSync(release, 'release');
      if (!exited) child.kill('SIGTERM');
      await stopped;
    }
  },
  15000,
);

it('waits for a complete valid port after an initially partial file', async () => {
  const file = join(root(), 'DevToolsActivePort');
  writeFileSync(file, '');
  const waiting = waitForOwnedDebuggingPort(file, { hasExited: () => false, timeoutMs: 1000 });
  writeFileSync(file, '32123\n/devtools/test');
  await expect(waiting).resolves.toBe(32123);
});
it('never accepts an invalid port or a port after its owned process exited', async () => {
  const file = join(root(), 'DevToolsActivePort');
  writeFileSync(file, '99999\n/devtools/test');
  await expect(waitForOwnedDebuggingPort(file, { hasExited: () => false, timeoutMs: 50 })).resolves.toBeUndefined();
  writeFileSync(file, '9222\n/devtools/test');
  await expect(waitForOwnedDebuggingPort(file, { hasExited: () => true, timeoutMs: 50 })).resolves.toBeUndefined();
});
it('retains the owned launch abort fence', async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(
    waitForOwnedDebuggingPort(join(root(), 'DevToolsActivePort'), {
      hasExited: () => false,
      signal: controller.signal,
    }),
  ).rejects.toMatchObject({ name: 'AbortError' });
});
