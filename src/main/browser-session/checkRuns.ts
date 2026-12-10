/**
 * The check run of a source that stopped its browser account (add-browser-session-sources D7). The recovery check of
 * an account that shows "Brief needs an update" (`updateCheck.ts`) reads the identity first. When that passes, it runs
 * the ordinary scheduled run of each source whose own read stopped the account, before the account leaves
 * `needs-update`. While that run runs:
 *
 * - the account stays `needs-update`, so every other source and every write of the account stay refused;
 * - only the scheduled run of that source account may start (`scheduledBrowserRunAllowed`);
 * - the run specs of the account get the lease purpose `check` (`withBrowserCheckPurpose`), and main grants a check
 *   lease to a worker only for an account whose check runs now. The run reads, paces and refuses a changed page as an
 *   ordinary run does.
 *
 * Main owns this state, in memory only. Each check run ends when its run settles, also after a throw.
 */
import type { BrowserAccountKey, BrowserAccountState } from '../../shared/web/browserSession';
import type { BackfillSpec } from '../workers/backfill-protocol';

/** The browser account of each source account whose check run runs now, by source account id. */
const running = new Map<string, BrowserAccountKey>();

const sameAccount = (a: BrowserAccountKey, b: BrowserAccountKey): boolean =>
  a.provider === b.provider && a.accountKey === b.accountKey;

/** Runs `run` as the check run of the source account `accountId` of the browser account `account`. */
export async function runAsBrowserCheck<T>(
  accountId: string,
  account: BrowserAccountKey,
  run: () => Promise<T>,
): Promise<T> {
  running.set(accountId, account);
  try {
    return await run();
  } finally {
    running.delete(accountId);
  }
}

/** True while the check run of the source account `accountId` runs. */
export function inBrowserCheck(accountId: string): boolean {
  return running.has(accountId);
}

/** True while a check run of a source of `account` runs. */
export function browserAccountInCheck(account: BrowserAccountKey): boolean {
  for (const held of running.values()) if (sameAccount(held, account)) return true;
  return false;
}

/**
 * The rule of a scheduled browser run of the source account `accountId`: it starts only while its account is
 * `connected`, or while the account is `needs-update` and this run is the account's check run.
 */
export function scheduledBrowserRunAllowed(state: BrowserAccountState | null, accountId: string): boolean {
  return state === 'connected' || (state === 'needs-update' && inBrowserCheck(accountId));
}

/** The run spec with the lease purpose `check` when its browser account's check runs now, else the same spec. */
export function withBrowserCheckPurpose(spec: BackfillSpec): BackfillSpec {
  if (!('browser' in spec) || !spec.browser || !browserAccountInCheck(spec.browser.account)) return spec;
  return { ...spec, browser: { ...spec.browser, purpose: 'check' } } as BackfillSpec;
}
