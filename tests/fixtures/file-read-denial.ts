/** Deny reads only on caller-owned test files; restore with the returned function. */
import { execFileSync } from 'node:child_process';
import { chmodSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
export function denyOwnedFileRead(file: string): () => void {
  return denyOwnedAccess(file, 'R', 0o000, 0o600);
}
/** Exercise failed temp-file creation in an owned test directory. */
export function denyOwnedDirectoryWrite(directory: string): () => void {
  return denyOwnedAccess(directory, 'W', 0o500, 0o700);
}
function denyOwnedAccess(
  file: string,
  rights: 'R' | 'W' | 'D' | 'DC',
  deniedMode: number,
  restoredMode: number,
): () => void {
  if (process.platform !== 'win32') {
    chmodSync(file, deniedMode);
    return () => chmodSync(file, restoredMode);
  }
  const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  const who = execFileSync(join(system, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  const sid = /"(S-\d(?:-\d+)+)"\s*$/m.exec(who)?.[1];
  if (!sid) throw Error('Windows test user SID unavailable');
  const icacls = join(system, 'icacls.exe');
  execFileSync(icacls, [file, '/deny', '*' + sid + ':(' + rights + ')', '/q'], { windowsHide: true });
  return () => {
    execFileSync(icacls, [file, '/remove:d', '*' + sid, '/q'], { windowsHide: true });
  };
}

/** Deny deletion only below an owned test directory, including protected child ACLs. */
export function denyOwnedDirectoryDeletion(directory: string): () => void {
  if (process.platform !== 'win32') {
    const mode = statSync(directory).mode & 0o777;
    return denyOwnedAccess(directory, 'W', 0o500, mode);
  }
  const restores: Array<() => void> = [];
  const restore = () => {
    for (const reset of restores.reverse()) reset();
  };
  try {
    restores.push(denyOwnedAccess(directory, 'DC', 0o500, 0o700));
    for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
      restores.push(denyOwnedAccess(join(entry.parentPath, entry.name), 'D', 0o000, 0o600));
    }
    return restore;
  } catch (error) {
    restore();
    throw error;
  }
}
