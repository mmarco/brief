import type { SourceSyncSnapshot, SyncDisplayStatus } from '../../../shared/web/sourceSyncStatus';
import { relativeTime } from '../lib/relativeTime';
import { SourceLogo } from './ui/SourceLogo';
import { formatRecordDate } from '../lib/listDate.js';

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

/** A short reason for a known diagnostic code; a raw code never reaches the page. */
export function syncReason(code: string | null, status: SyncDisplayStatus): string | null {
  const fallback = FALLBACK_REASON[status];
  if (fallback === undefined) return null;
  if (code === null) return fallback;
  if (
    code === 'permission-denied' ||
    code === 'permission-required' ||
    code === 'EACCES' ||
    code === 'EPERM' ||
    code.endsWith('-permission-denied') ||
    code.endsWith('-access-denied') ||
    code === 'contacts-authorization-incomplete'
  )
    return 'Brief does not have access to this source';
  if (code === 'slack-session-unreadable')
    return 'macOS secure storage would not open the saved session; sign in again';
  if (code === 'reconnect-required' || code.includes('credential') || code.includes('scope'))
    return 'sign in again to continue';
  if (code === 'run-stalled') return 'the check stopped making progress and was ended';
  if (code.endsWith('-rate-limited')) return 'the service asked Brief to slow down';
  if (code.endsWith('-api-disabled')) return 'this service is turned off for Brief’s Google project';
  if (code.endsWith('-reimport-required')) return 'the source changed; reimport to continue';
  if (code === 'apple-calendar-binding-unavailable') return 'Brief could not load its Calendar reader';
  if (code === 'contacts-snapshot-limit') return 'the address book is larger than Brief reads at once';
  if (code === 'google-calendar-too-many-calendars') return 'this account has more calendars than Brief reads';
  if (code.endsWith('-unavailable')) return 'Brief could not reach this source';
  if (code.endsWith('-invalid-response') || code.endsWith('-page-stalled') || code.endsWith('-page-too-large'))
    return 'the service sent a response Brief could not use';
  return fallback;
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
  else if (STATE[row.status]) {
    const reason = syncReason(row.errorCode, row.status);
    parts.push(reason ? `${STATE[row.status]}: ${reason}` : STATE[row.status]);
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
  else if (STATE[row.status]) {
    const reason = syncReason(row.errorCode, row.status);
    parts.push(reason ? `${STATE[row.status]}: ${reason}` : STATE[row.status]);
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
