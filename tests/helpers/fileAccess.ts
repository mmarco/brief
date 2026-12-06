import { execFileSync } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

/** OS access-control evidence for owned test files; never changes permissions. */
export async function hasPrivateFileAccess(file: string): Promise<boolean> {
  if (process.platform !== 'win32') return ((await stat(file)).mode & 0o777) === 0o600;
  const result = execFileSync(
    process.env.PWSH_EXE || 'pwsh.exe',
    [
      '-NoProfile',
      '-File',
      fileURLToPath(new URL('../fixtures/private-file-access.ps1', import.meta.url)),
      '-Path',
      file,
    ],
    { encoding: 'utf8', windowsHide: true },
  );
  return JSON.parse(result) === true;
}
