/** Native permission assertions; POSIX mode bits do not represent a Windows DACL. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { expect } from 'vitest';
export function expectPrivateFile(file: string): void {
  if (process.platform !== 'win32') {
    expect(statSync(file).mode & 0o777).toBe(0o600);
    return;
  }
  const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  const identity = execFileSync(join(system, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
  });
  const sid = /"(S-\d(?:-\d+)+)"\s*$/m.exec(identity)?.[1];
  if (!sid) throw Error('Native Windows user SID probe failed');
  const temp = realpathSync(tmpdir()),
    root = realpathSync(mkdtempSync(join(temp, 'brief-private-acl-')));
  try {
    const output = join(root, 'permissions.sddl');
    execFileSync(join(system, 'icacls.exe'), [file, '/save', output, '/q'], { windowsHide: true, timeout: 5000 });
    const bytes = readFileSync(output);
    const sddl = bytes.toString('utf16le');
    const allowed = new Set([sid, 'SY', 'BA', 'OW']);
    const aces = [...sddl.matchAll(/\((A|OA|XA|ZA);([^;]*);[^;]*;[^;]*;[^;]*;([^)]+)\)/g)].filter(
      (ace) => !ace[2]!.includes('IO'),
    );
    expect(aces.length).toBeGreaterThan(0);
    expect(
      aces.every((ace) => allowed.has(ace[3]!)),
      'Credential DACL must grant access only to the current user, SYSTEM or administrators',
    ).toBe(true);
  } finally {
    const target = relative(temp, root);
    if (!target || target.startsWith('..') || isAbsolute(target)) throw Error('Unsafe ACL probe cleanup');
    rmSync(root, { recursive: true, maxRetries: 10, retryDelay: 20 });
  }
}
