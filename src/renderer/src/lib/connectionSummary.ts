import type { ConnectionEvidence, SourceSyncSnapshot } from '../../../shared/web/sourceSyncStatus';
import { failureCategory } from '../../../shared/web/sourceFailureCodes';
import type { StatusMarkKind } from '../components/StatusMark';

export function syncDelayed(row: SourceSyncSnapshot) {
  if (
    !row.enabled ||
    !row.connection ||
    !row.errorCode ||
    row.status === 'permission-required' ||
    row.status === 'unavailable'
  )
    return false;
  return ['transient', 'rate-limited'].includes(failureCategory(row.errorCode));
}

export function retryLabel(at: number | null, now: number) {
  if (at === null || at <= now) return 'Waiting to check';
  const seconds = Math.ceil((at - now) / 1000);
  return (
    'Retrying in ' +
    (seconds >= 60 ? Math.ceil(seconds / 60) + ' min' : seconds + (seconds === 1 ? ' second' : ' seconds'))
  );
}

export interface ConnectionSummary {
  total: number;
  confirmed: number;
  delayed: number;
  kind: StatusMarkKind;
  label: string;
  checking: boolean;
}

export function connectionSummary(rows: readonly SourceSyncSnapshot[], now: number, stale: boolean): ConnectionSummary {
  const live = rows.filter((r) => r.enabled && r.status !== 'disconnected');
  const groups = new Map<string, ConnectionEvidence['phase']>();
  const blocked = new Set<string>();
  let delayed = 0;
  let checking = false;
  let offline = false;
  for (const row of live) {
    const c = row.connection;
    const key = c?.groupId ?? row.accountId;
    const phase = c?.phase ?? 'checking';
    if (!groups.has(key) || phase !== 'verified') groups.set(key, phase);
    if (
      ['sign-in-needed', 'permission-denied', 'needs-update', 'unavailable'].includes(phase) ||
      c?.access === 'denied' ||
      c?.access === 'unavailable' ||
      row.errorCode === 'source-needs-update'
    )
      blocked.add(key);
    if (syncDelayed(row)) delayed++;
    if (phase === 'checking' || (phase === 'waiting' && c?.retryAt != null && c.retryAt <= now)) checking = true;
    if (phase === 'offline') offline = true;
  }
  const total = groups.size;
  const confirmed = stale ? 0 : [...groups.values()].filter((p) => p === 'verified').length;
  const info = { total, confirmed, checking, delayed };
  if (stale || !total) return { ...info, kind: 'off', label: stale ? 'Status unavailable' : 'No enabled connections' };
  const count = confirmed + ' of ' + total + ' confirmed';
  if (blocked.size)
    return {
      ...info,
      kind: 'need',
      label: count + ' · ' + blocked.size + ' ' + (blocked.size === 1 ? 'needs' : 'need') + ' attention',
    };
  if (offline) return { ...info, kind: 'off', label: 'Offline · Checks resume when you reconnect' };
  if (confirmed < total)
    return {
      ...info,
      kind: checking ? 'busy' : 'off',
      label: checking
        ? 'Checking connections · ' + count
        : count +
          (live.some((row) => row.connection?.waitReason === 'busy')
            ? ' · Waiting for browser'
            : ' · Retrying automatically'),
    };
  const label = total === 1 ? 'Account connected' : 'All ' + total + ' accounts connected';
  return {
    ...info,
    kind: delayed ? 'busy' : 'on',
    label: delayed ? label + ' · ' + delayed + ' delayed sync' + (delayed === 1 ? '' : 's') : label,
  };
}
