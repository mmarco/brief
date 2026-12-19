import { expect, it } from 'vitest';
import { connectionSummary } from './connectionSummary';
import type { SourceSyncSnapshot } from '../../../shared/web/sourceSyncStatus';
const row: SourceSyncSnapshot = {
  source: 'gmail',
  enabled: true,
  accountId: 'a',
  label: null,
  status: 'waiting-to-retry',
  lastAttemptAt: 1,
  lastSuccessAt: 2,
  nextEligibleAt: 5000,
  errorCode: 'source-check-failed',
  filePending: 0,
  fileFailed: 0,
  projectionPending: 0,
  projectionFailed: 0,
  connection: { groupId: 'a', generation: '1', access: 'pending', phase: 'checking', verifiedAt: null, retryAt: null },
};
it('counts identities, distinguishes service delay and never promotes stale or empty results', () => {
  expect(connectionSummary([row, { ...row, source: 'google-drive' }], 0, false)).toMatchObject({
    total: 1,
    confirmed: 0,
    kind: 'busy',
  });
  const good = { ...row, connection: { ...row.connection!, phase: 'verified' as const } };
  expect(connectionSummary([good], 0, false)).toMatchObject({ confirmed: 1, delayed: 1, kind: 'busy' });
  expect(connectionSummary([good], 0, true).kind).toBe('off');
  expect(connectionSummary([], 0, false).kind).toBe('off');
  expect(
    connectionSummary(
      [row, { ...row, connection: { ...row.connection!, groupId: 'b', phase: 'sign-in-needed' } }],
      0,
      false,
    ).kind,
  ).toBe('need');
});
