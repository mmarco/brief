/**
 * Playwright global setup: one ledger of launched test profiles per run. Workers inherit its path through the
 * environment and append each launch (e2e/helpers/launchedApps.ts). The returned teardown stops whatever is still
 * running for those profiles, which covers a worker that was killed before its own exit hook ran.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reapLedger } from './launchedApps';

export default function launchLedger(): () => void {
  const dir = mkdtempSync(join(tmpdir(), 'brief-e2e-launches-'));
  const ledger = join(dir, 'launched.txt');
  writeFileSync(ledger, '', { mode: 0o600 });
  process.env.BRIEF_E2E_LAUNCH_LEDGER = ledger;
  return () => {
    const stopped = reapLedger(ledger);
    if (stopped) console.log(`[e2e] stopped ${stopped} test app process(es) that specs left running`);
    rmSync(dir, { recursive: true, force: true });
  };
}
