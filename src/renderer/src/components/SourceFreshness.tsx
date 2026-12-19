import { syncDelayed } from '../lib/connectionSummary';
import type { SourceSyncSnapshot, SyncDisplayStatus } from '../../../shared/web/sourceSyncStatus';
import { relativeTime } from '../lib/relativeTime';
import { SourceLogo } from './ui/SourceLogo';
import { formatRecordDate } from '../lib/listDate.js';
import type { SourceKind } from '../../../shared/web/sourceDescriptors';
import { failureCategory } from '../../../shared/web/sourceFailureCodes';
import { failureProviderName, failureReason } from '../../../shared/web/sourceFailureCopy';

/**
 * Per-account check status. A completed check is not a claim that every file
 * copy or search update is done, so those backlogs are listed separately, and
 * nothing here says a source is synced instantly.
 */
const STATE: Record<SyncDisplayStatus, string> = {
  idle: '',
  queued: 'Check queued',
  checking: 'Checking now',
  'waiting-to-retry': 'Waiting to retry',
  'permission-required': 'Needs permission',
  'reconnect-required': 'Reconnect needed',
  unavailable: 'Source unavailable',
  disconnected: 'Disconnected',
};

const FALLBACK_REASON: Partial<Record<SyncDisplayStatus, string>> = {
  'waiting-to-retry': 'the last check did not finish',
  unavailable: 'Brief could not read this source',
  'permission-required': 'Brief does not have access to this source',
  'reconnect-required': 'sign in again to continue',
};

/**
 * A short reason for a known diagnostic code, from the failure catalog (make-source-imports-resilient D11); a raw code
 * never reaches the page. A source whose account stopped for a changed page waits for that account: a sign-in does not
 * help it. An unknown code gives the status's own reason.
 */
export function syncReason(code: string | null, status: SyncDisplayStatus, source?: SourceKind): string | null {
  const fallback = FALLBACK_REASON[status];
  if (fallback === undefined) return null;
  if (code === null) return fallback;
  if (failureCategory(code) === 'needs-update' && (status === 'reconnect-required' || status === 'unavailable'))
    return `waits for ${source ? failureProviderName(source) : 'the account'} to be checked`;
  return failureReason(code) ?? fallback;
}

function checkStateText(row: SourceSyncSnapshot): string {
  if (syncDelayed(row)) return 'Sync delayed · Brief retries automatically';
  const phase = row.connection?.phase;
  if (phase === 'checking') return 'Checking connection';
  if (phase === 'waiting')
    return row.connection?.waitReason === 'busy' ? 'Waiting for browser' : 'Retrying automatically';
  if (phase === 'offline') return 'Offline';
  if (phase === 'sign-in-needed') return 'Sign in again';
  if (phase === 'needs-update') return 'Brief needs an update';
  if (phase === 'verified' && row.connection?.access === 'pending' && row.status === 'idle' && !row.errorCode)
    return 'Awaiting first sync';
  const state = STATE[row.status];
  if (row.enabled && row.errorCode === 'source-needs-update') {
    const reason = failureReason(row.errorCode)!;
    return state ? `${state}: ${reason}` : reason;
  }
  const reason = syncReason(row.errorCode, row.status, row.source);
  return state && reason ? `${state}: ${reason}` : state;
}

function checkedText(row: SourceSyncSnapshot, now: number): string {
  if (row.lastSuccessAt === null) return row.status === 'idle' ? 'Waiting for first check' : 'Not checked yet';
  const ago = relativeTime(row.lastSuccessAt, now);
  return ago === 'just now' ? 'Checked just now' : `Checked ${ago} ago`;
}

/** One line per account. `stale` means the newest status read failed. */
export function sourceFreshnessText(row: SourceSyncSnapshot, now: number = Date.now(), stale = false): string {
  const parts: string[] = [];
  if (stale) parts.push('Status unavailable');
  else {
    const detail = checkStateText(row);
    if (detail) parts.push(detail);
  }
  parts.push(checkedText(row, now));
  if (!stale && row.status === 'waiting-to-retry' && row.nextEligibleAt !== null)
    parts.push(`Next try ${formatRecordDate(row.nextEligibleAt, false)}`);
  return parts.join(' · ');
}

/**
 * One account's check folded into another line (Settings' app rows): when it
 * was checked, for the status mark ("checked just now"), and what still waits
 * or went wrong, for the line beneath. Nothing is dropped from the full line.
 */
export function freshnessParts(
  row: SourceSyncSnapshot,
  now: number = Date.now(),
  stale = false,
): { checked: string; detail: string } {
  const parts: string[] = [];
  if (stale) parts.push('Status unavailable');
  else {
    const detail = checkStateText(row);
    if (detail) parts.push(detail);
  }
  if (!stale && row.status === 'waiting-to-retry' && row.nextEligibleAt !== null)
    parts.push(`Next try ${formatRecordDate(row.nextEligibleAt, false)}`);
  const backlog = sourceBacklogText(row);
  if (backlog) parts.push(backlog);
  const checked = checkedText(row, now);
  return { checked: checked.charAt(0).toLowerCase() + checked.slice(1), detail: parts.join(' · ') };
}

function counts(items: readonly [number, string][]): string {
  return items
    .filter(([n]) => n > 0)
    .map(([n, label]) => `${n.toLocaleString()} ${label}`)
    .join(', ');
}

/** File copies and search updates appear only when something waits or failed. */
export function sourceBacklogText(row: SourceSyncSnapshot): string {
  const files = counts([
    [row.filePending, 'waiting to copy'],
    [row.fileFailed, 'need attention'],
  ]);
  const search = counts([
    [row.projectionPending, 'pending'],
    [row.projectionFailed, 'failed'],
  ]);
  return [files ? `Files: ${files}` : '', search ? `Search update: ${search}` : ''].filter(Boolean).join(' · ');
}

export function SourceFreshness({
  rows,
  stale = false,
  now,
}: {
  rows: readonly SourceSyncSnapshot[];
  stale?: boolean | undefined;
  now?: number | undefined;
}): JSX.Element | null {
  if (rows.length === 0) return null;
  const at = now ?? Date.now();
  return (
    <div className="source-freshness" role="group" aria-label="Source check status">
      {rows.map((row) => {
        const backlog = sourceBacklogText(row);
        return (
          <p key={row.accountId} data-testid={`freshness-${row.accountId}`}>
            <span>
              <SourceLogo source={row.source} /> {row.label ?? row.source}: {sourceFreshnessText(row, at, stale)}
            </span>
            {backlog ? <span> · {backlog}</span> : null}
          </p>
        );
      })}
    </div>
  );
}
