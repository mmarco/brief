import type { SourceAccount } from '../../db/source/sourceAccounts';
import type { BackfillSpec, BrowserSessionSpec } from '../workers/backfill-protocol';
import type { RunBackfillResult } from '../workers/backfill-protocol.js';
import type { SyncRunResult } from '../sourceSyncScheduler';
import { assertNever } from '../../shared/web/assertNever';

export type GoogleSyncSource = 'gmail' | 'google-calendar' | 'google-contacts' | 'google-drive';
export interface GoogleSyncDispatchPorts {
  backfill(spec: BackfillSpec, signal: AbortSignal): Promise<RunBackfillResult>;
  gmailWindowDays(): number;
  workDomains(): readonly string[];
  /**
   * The account's browser session (add-browser-session-sources tasks 4.5 and 6.1 to 6.3), or why the check waits.
   * Read at dispatch, never captured in a timer or persisted in a schedule row.
   */
  browser(source: GoogleSyncSource): Promise<BrowserSessionSpec | { blocked: 'reconnect-required' | 'unavailable' }>;
}

export async function dispatchGoogleSync(
  source: GoogleSyncSource,
  account: SourceAccount,
  generation: number,
  ports: GoogleSyncDispatchPorts,
  signal: AbortSignal,
): Promise<SyncRunResult> {
  const browser = await ports.browser(source);
  if ('blocked' in browser)
    return {
      state: 'blocked',
      reason: browser.blocked,
      errorCode: browser.blocked === 'reconnect-required' ? 'sign-in-needed' : 'browser-unavailable',
    };
  const sourceAccount = { id: account.id, key: account.account_key, generation };
  let spec: BackfillSpec;
  switch (source) {
    case 'gmail':
      spec = {
        kind: 'gmail',
        sourceAccount,
        step: 'metadata',
        browser,
        workDomains: ports.workDomains(),
        backfillDays: ports.gmailWindowDays(),
      };
      break;
    case 'google-calendar':
      spec = { kind: 'google-calendar', sourceAccount, browser, workDomains: ports.workDomains() };
      break;
    case 'google-contacts':
      spec = { kind: 'google-contacts', sourceAccount, browser };
      break;
    case 'google-drive':
      spec = { kind: 'google-drive', sourceAccount, browser };
      break;
    default:
      return assertNever(source);
  }
  const result = await ports.backfill(spec, signal);
  return {
    state: result.yielded ? 'yielded' : 'completed',
    ...(result.accountOutcomes ? { accountOutcomes: result.accountOutcomes } : {}),
  };
}
