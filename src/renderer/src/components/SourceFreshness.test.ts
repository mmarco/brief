import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SourceSyncSnapshot } from '../../../shared/web/sourceSyncStatus';
import { SourceFreshness, sourceBacklogText, sourceFreshnessText, syncReason } from './SourceFreshness';

const NOW = Date.parse('2026-09-21T12:00:00Z');
const base: SourceSyncSnapshot = {
  accountId: 'account',
  source: 'gmail',
  label: 'Account',
  enabled: true,
  status: 'idle',
  lastAttemptAt: null,
  lastSuccessAt: null,
  nextEligibleAt: null,
  errorCode: null,
  filePending: 3,
  fileFailed: 1,
  projectionPending: 2,
  projectionFailed: 0,
};
const quiet = { ...base, filePending: 0, fileFailed: 0, projectionPending: 0, projectionFailed: 0 };
describe('source freshness', () => {
  it('distinguishes the check from file and search backlogs, in plain words', () => {
    const html = renderToStaticMarkup(
      createElement(SourceFreshness, { rows: [{ ...base, lastSuccessAt: NOW - 5 * 60_000 }], now: NOW }),
    );
    expect(html).toContain('Account: Checked 5m ago');
    expect(html).toContain('Files: 3 waiting to copy, 1 need attention');
    expect(html).toContain('Search update: 2 pending');
    expect(html).not.toContain('0 failed');
    expect(html).not.toContain('projection');
    expect(html).toContain('role="group"');
  });
  // Value: protects=failed files show apart from waiting files, in 1 wording for every source
  // (make-source-imports-resilient 16.3); fails_when=failed files are added to the waiting count, or the words differ;
  // why_new=16.3; seam=none
  it('shows failed files apart from waiting files', () => {
    expect(sourceBacklogText({ ...quiet, filePending: 5, fileFailed: 3 })).toBe(
      'Files: 5 waiting to copy, 3 need attention',
    );
  });
  it('omits backlog segments whose counts are zero', () => {
    expect(sourceBacklogText(quiet)).toBe('');
    expect(sourceBacklogText({ ...quiet, fileFailed: 2 })).toBe('Files: 2 need attention');
    expect(sourceBacklogText({ ...quiet, projectionFailed: 1 })).toBe('Search update: 1 failed');
    const html = renderToStaticMarkup(
      createElement(SourceFreshness, { rows: [{ ...quiet, lastSuccessAt: NOW }], now: NOW }),
    );
    expect(html).not.toContain('Files');
    expect(html).not.toContain('Search update');
  });
  it('renders nothing for no rows', () => {
    expect(renderToStaticMarkup(createElement(SourceFreshness, { rows: [] }))).toBe('');
  });
  it('renders all actionable states without claiming a completed check', () => {
    for (const status of [
      'queued',
      'checking',
      'waiting-to-retry',
      'permission-required',
      'reconnect-required',
      'unavailable',
      'disconnected',
    ] as const)
      expect(sourceFreshnessText({ ...base, status }, NOW)).toContain('Not checked yet');
    expect(sourceFreshnessText({ ...base, status: 'waiting-to-retry', nextEligibleAt: 100 }, NOW)).toContain(
      'Next try',
    );
    expect(sourceFreshnessText({ ...base, status: 'waiting-to-retry', nextEligibleAt: null }, NOW)).not.toContain(
      'Next try',
    );
  });
  it('uses one phrasing for an idle account and never claims a check before the first one', () => {
    expect(sourceFreshnessText(base, NOW)).toBe('Waiting for first check');
    expect(sourceFreshnessText({ ...base, lastSuccessAt: NOW - 2 * 3_600_000 }, NOW)).toBe('Checked 2h ago');
    expect(sourceFreshnessText({ ...base, lastSuccessAt: NOW }, NOW)).toBe('Checked just now');
    expect(sourceFreshnessText({ ...base, status: 'checking', lastSuccessAt: NOW }, NOW)).toBe(
      'Checking now · Checked just now',
    );
    const html = renderToStaticMarkup(
      createElement(SourceFreshness, { rows: [{ ...base, label: null, source: 'apple-notes' }], now: NOW }),
    );
    expect(html).toContain('apple-notes: Waiting for first check');
  });
  it('gives a human reason for problem states and never shows a raw code', () => {
    expect(sourceFreshnessText({ ...base, status: 'waiting-to-retry', errorCode: 'source-check-failed' }, NOW)).toBe(
      'Waiting to retry: the last check did not finish · Not checked yet',
    );
    expect(
      sourceFreshnessText({ ...base, status: 'waiting-to-retry', errorCode: 'google-calendar-rate-limited' }, NOW),
    ).toContain('the service asked Brief to slow down');
    expect(
      sourceFreshnessText({ ...base, status: 'permission-required', errorCode: 'apple-calendar-access-denied' }, NOW),
    ).toContain('Needs permission: Brief does not have access to this source');
    expect(
      sourceFreshnessText({ ...base, status: 'unavailable', errorCode: 'mail-store-reimport-required' }, NOW),
    ).toContain('reimport to continue');
    expect(sourceFreshnessText({ ...base, status: 'reconnect-required', errorCode: null }, NOW)).toContain(
      'Reconnect needed: sign in again',
    );
    expect(
      sourceFreshnessText({ ...base, status: 'reconnect-required', errorCode: 'slack-session-unreadable' }, NOW),
    ).toContain('Reconnect needed: macOS secure storage would not open the saved session; sign in again');
    for (const code of [
      'source-check-failed',
      'stale-generation',
      'fixture-cleanup-failed',
      'google-contacts-page-stalled',
      'contacts-unavailable',
    ])
      for (const status of ['waiting-to-retry', 'unavailable', 'permission-required', 'reconnect-required'] as const)
        expect(sourceFreshnessText({ ...base, status, errorCode: code }, NOW)).not.toContain(code);
    expect(syncReason('source-check-failed', 'checking')).toBeNull();
    expect(syncReason('source-check-failed', 'idle')).toBeNull();
  });
  it('says a check ended for making no progress (run-stalled) in plain words', () => {
    expect(syncReason('run-stalled', 'waiting-to-retry')).toBe('the check stopped making progress and was ended');
    // A refused conversation is not a source that Brief could not reach.
    expect(syncReason('outlook-mail-conversation-unavailable', 'waiting-to-retry')).toBe(
      'Outlook could not give 1 conversation',
    );
    expect(syncReason('outlook-mail-unavailable', 'waiting-to-retry')).toBe('Brief could not reach this source');
    const text = sourceFreshnessText(
      { ...quiet, status: 'waiting-to-retry', errorCode: 'run-stalled', nextEligibleAt: NOW + 60_000 },
      NOW,
    );
    expect(text).toContain('the check stopped making progress and was ended');
    expect(text).not.toContain('run-stalled');
  });
  it('reads its reasons from the failure catalog (make-source-imports-resilient D11)', () => {
    // A source of a stopped account waits for the account: a sign-in does not help.
    const waits = syncReason('needs-update', 'reconnect-required', 'apple-contacts');
    expect(waits).toBe('waits for the Apple Account to be checked');
    expect(
      sourceFreshnessText(
        { ...base, source: 'google-contacts', status: 'reconnect-required', errorCode: 'needs-update' },
        NOW,
      ),
    ).toContain('Reconnect needed: waits for Google to be checked');
    expect(
      sourceFreshnessText(
        { ...base, source: 'google-contacts', status: 'reconnect-required', errorCode: 'needs-update' },
        NOW,
      ),
    ).not.toContain('sign in again');
    // Data that Advanced Data Protection keeps from the web.
    const protectedText = syncReason('icloud-data-protected', 'unavailable', 'apple-notes');
    expect(protectedText).toContain('protected');
    expect(protectedText).not.toContain('try');
    // An item code gives its part text.
    expect(syncReason('gmail-message-unavailable', 'waiting-to-retry', 'gmail')).toBe('Gmail could not give 1 message');
    expect(syncReason('google-drive-not-found', 'waiting-to-retry', 'google-drive')).toBe(
      '1 file is no longer available',
    );
  });

  it('marks a stale snapshot instead of repeating its old state', () => {
    const text = sourceFreshnessText({ ...base, status: 'checking', lastSuccessAt: NOW - 60_000 }, NOW, true);
    expect(text).toBe('Status unavailable · Checked 1m ago');
    expect(text).not.toContain('Checking now');
  });
});
