import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * True only when `moduleUrl` is the file the process was started on: `vite-node --script` puts the script's path in
 * `argv[1]`. A script or test that imports a probe for its helpers has another entry, so it never runs the probe
 * (probe-hot-reads reads the real profile in place; probe-outlook-mail signs in to a real Microsoft account).
 */
export function isEntryModule(moduleUrl: string, entry: string | undefined): boolean {
  if (!entry) return false;
  try {
    return realpathSync(fileURLToPath(moduleUrl)) === realpathSync(resolve(entry));
  } catch {
    return false;
  }
}
