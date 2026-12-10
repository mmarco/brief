/**
 * The upgrade pass of accounts connected before the browser session (add-browser-session-sources D9 step 2). At start,
 * for each provider, every enabled account shows "Sign in again", and
 * Brief deletes its own stored tokens and helper credential files for that provider. It keeps every record and revokes
 * nothing at the provider. Each provider's pass is a durable step: it runs once.
 *
 * Scope: it removes only the listed paths inside Brief's data folder. A link is removed, never what it points to.
 */
import { lstat, readdir, rm } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import type { Db } from '../../db/index';
import { browserAccountState, setBrowserAccountState } from '../../db/browser/browserAccounts';
import { markUpgradeStep, upgradeStepDone } from '../../db/browser/browserUpgradeSteps';
import { enabledSourceAccountKeys } from '../../db/source/sourceAccounts';
import type { BrowserProvider } from '../../shared/web/browserSession';
import { providerSources } from './disconnect';

/** The providers whose accounts sign in again after the upgrade. Apple has its own upgrade (D9 step 5). */
export const SIGN_IN_AGAIN_PROVIDERS: readonly BrowserProvider[] = ['google', 'microsoft', 'slack', 'whatsapp'];

/**
 * Brief's own credential files of each provider, relative to its data folder (D9 step 2). A path that ends in `*.bin`
 * names the `.bin` files of that folder only.
 */
export const UPGRADE_CREDENTIAL_PATHS: ReadonlyArray<{ provider: BrowserProvider; paths: readonly string[] }> = [
  {
    provider: 'google',
    paths: ['connector-state/google-accounts', 'connector-state/gmail-tokens.bin', 'gog-home'],
  },
  { provider: 'microsoft', paths: ['connector-state/microsoft-accounts'] },
  { provider: 'slack', paths: ['connector-state/slack-accounts/*.bin', 'slack/stores'] },
  { provider: 'whatsapp', paths: ['whatsapp/stores'] },
];

export const signInAgainStep = (provider: BrowserProvider): string => `sign-in-again:${provider}`;

export interface UpgradeDeps {
  db: Db;
  /** Brief's data folder. Nothing outside it is removed. */
  userData: string;
  now(): number;
}

export interface UpgradeReport {
  /** The providers whose pass ran now. */
  upgraded: BrowserProvider[];
  /** How many accounts the pass set to "Sign in again" now. Repair sign-ins offers each of them (D17). */
  signInAgain: number;
}

/** The absolute path of `relative` inside `userData`; throws for a path that leaves it. */
function inside(userData: string, relative: string): string {
  const root = resolve(userData);
  const path = resolve(root, relative);
  if (!path.startsWith(root + sep)) throw new Error('the upgrade removes only paths inside Brief’s data folder');
  return path;
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

/** Removes one listed path. `rm` removes a link itself, never what it points to. */
async function removeCredentialPath(userData: string, relative: string): Promise<void> {
  if (relative.endsWith('/*.bin')) {
    const dir = inside(userData, relative.slice(0, -'/*.bin'.length));
    if (!(await exists(dir))) return;
    for (const name of await readdir(dir))
      if (name.endsWith('.bin')) await rm(inside(dir, name), { force: true, recursive: true });
    return;
  }
  const path = inside(userData, relative);
  if (await exists(path)) await rm(path, { recursive: true, force: true });
}

export async function runBrowserSessionUpgrade(deps: UpgradeDeps): Promise<UpgradeReport> {
  const { db } = deps;
  const upgraded: BrowserProvider[] = [];
  let signInAgain = 0;
  for (const provider of SIGN_IN_AGAIN_PROVIDERS) {
    const step = signInAgainStep(provider);
    if (upgradeStepDone(db, step)) continue;
    const at = deps.now();
    // Immediate: the transaction reads, then writes. It takes the write lock first, so a commit of the backfill worker
    // waits instead of failing the first write (SQLITE_BUSY; review 14.1, finding 12).
    db.transaction(() => {
      for (const accountKey of enabledSourceAccountKeys(db, providerSources(provider))) {
        const account = { provider, accountKey };
        if (browserAccountState(db, account) !== null) continue;
        setBrowserAccountState(db, account, 'sign-in-again', at);
        signInAgain += 1;
      }
    }).immediate();
    for (const entry of UPGRADE_CREDENTIAL_PATHS.filter((p) => p.provider === provider))
      for (const path of entry.paths) await removeCredentialPath(deps.userData, path);
    markUpgradeStep(db, step, deps.now());
    upgraded.push(provider);
  }
  return { upgraded, signInAgain };
}
