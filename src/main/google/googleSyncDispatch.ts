import type { GmailCredentials, GmailTokens } from '../../connectors/gmail/auth';
import type { SourceAccount } from '../../db/source/sourceAccounts';
import type { BackfillSpec } from '../workers/backfill-protocol';
import type { RunBackfillResult } from '../workers/backfill-protocol.js';
import type { SyncRunResult } from '../sourceSyncScheduler';
import { assertNever } from '../../shared/web/assertNever';

export type GoogleSyncSource = 'gmail' | 'google-calendar' | 'google-contacts' | 'google-drive';
export interface GoogleSyncDispatchPorts {
  /** Read at dispatch, never captured in a timer or persisted in a schedule row. */
  credential(): { credentials: GmailCredentials; tokens: GmailTokens } | null;
  hasScope(tokens: GmailTokens, source: GoogleSyncSource): boolean;
  backfill(spec: BackfillSpec, signal: AbortSignal): Promise<RunBackfillResult>;
  revoked(): void;
  gmailPaths(): { gogBinaryPath: string; gogHome: string };
  gmailWindowDays(): number;
  workDomains(): readonly string[];
  /** Gmail's dev fixture swaps the helper and token endpoint; scheduled runs must match manual ones. */
  fixture(): boolean;
}

export async function dispatchGoogleSync(
  source: GoogleSyncSource,
  account: SourceAccount,
  generation: number,
  ports: GoogleSyncDispatchPorts,
  signal: AbortSignal,
): Promise<SyncRunResult> {
  const grant = ports.credential();
  if (!grant) return { state: 'blocked', reason: 'reconnect-required', errorCode: 'google-credential-missing' };
  if (!ports.hasScope(grant.tokens, source))
    return { state: 'blocked', reason: 'reconnect-required', errorCode: `${source}-scope-missing` };
  const sourceAccount = { id: account.id, key: account.account_key, generation };
  let spec: BackfillSpec;
  switch (source) {
    case 'gmail':
      spec = {
        kind: 'gmail',
        sourceAccount,
        step: 'metadata',
        fixture: ports.fixture(),
        credentials: grant.credentials,
        tokens: grant.tokens,
        ...ports.gmailPaths(),
        workDomains: ports.workDomains(),
        backfillDays: ports.gmailWindowDays(),
      };
      break;
    case 'google-calendar':
      spec = {
        kind: 'google-calendar',
        sourceAccount,
        credentials: grant.credentials,
        tokens: grant.tokens,
        workDomains: ports.workDomains(),
      };
      break;
    case 'google-contacts':
      spec = { kind: 'google-contacts', sourceAccount, credentials: grant.credentials, tokens: grant.tokens };
      break;
    case 'google-drive':
      spec = { kind: 'google-drive', sourceAccount, credentials: grant.credentials, tokens: grant.tokens };
      break;
    default:
      return assertNever(source);
  }
  try {
    const result = await ports.backfill(spec, signal);
    return {
      state: result.yielded ? 'yielded' : 'completed',
      ...(result.accountOutcomes ? { accountOutcomes: result.accountOutcomes } : {}),
    };
  } catch (error) {
    if (error instanceof Error && error.name === 'GmailAuthRevokedError') {
      ports.revoked();
      return { state: 'blocked', reason: 'reconnect-required', errorCode: 'google-credential-revoked' };
    }
    throw error;
  }
}
