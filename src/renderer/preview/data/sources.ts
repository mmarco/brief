/** The preview's connected sources, as Content, Settings and sync status see them. */
import type { PreviewHandlers } from '../bridge.js';
import type { InspectionSummary } from '../../../shared/web/sourceInspection.js';
import type { SourceSyncSnapshot } from '../../../shared/web/sourceSyncStatus.js';
import { ACCOUNTS, DAY, HOUR, MINUTE, NOW } from './cast.js';

function summary(
  source: InspectionSummary['source'],
  account: { id: string; label: string },
  count: number,
  extra: Partial<InspectionSummary> = {},
): InspectionSummary {
  return {
    source,
    accountId: account.id,
    label: account.label,
    count,
    enabled: true,
    phase: 'complete',
    lastSuccess: NOW - 6 * MINUTE,
    lowerBound: NOW - 365 * DAY,
    pendingBodies: 0,
    pendingAttachments: 0,
    failedAttachments: 0,
    ...extra,
  };
}

export const SUMMARIES: InspectionSummary[] = [
  summary('gmail', ACCOUNTS.gmail, 18_432, { address: ACCOUNTS.gmail.label, storedAttachments: 2_140 }),
  summary('slack', ACCOUNTS.slack, 9_876, {
    slack: { selected: 14, importing: 0, pausedUntil: null, sessionLost: false, windowDays: 365 },
  }),
  summary('imessage', ACCOUNTS.imessage, 6_203, { storedAttachments: 812 }),
  summary('google-calendar', ACCOUNTS.googleCalendar, 1_284, {
    upperBound: NOW + 180 * DAY,
    calendars: [
      { id: 'preview-cal-work', name: 'Work', state: 'listed' },
      { id: 'preview-cal-team', name: 'Team holidays', state: 'listed' },
    ],
  }),
  summary('apple-calendar', ACCOUNTS.appleCalendar, 342, { upperBound: NOW + 180 * DAY, access: 'fullAccess' }),
  summary('apple-notes', ACCOUNTS.appleNotes, 517),
  summary('obsidian', ACCOUNTS.obsidian, 1_062, { vaultAccess: 'connected' }),
];

const snapshot = (s: InspectionSummary): SourceSyncSnapshot => ({
  accountId: s.accountId ?? s.source,
  source: s.source,
  label: s.label,
  enabled: s.enabled,
  status: 'idle',
  lastAttemptAt: NOW - 6 * MINUTE,
  lastSuccessAt: NOW - 6 * MINUTE,
  nextEligibleAt: NOW + HOUR / 4,
  errorCode: null,
  filePending: 0,
  fileFailed: 0,
  projectionPending: 0,
  projectionFailed: 0,
});

export const sourceHandlers: PreviewHandlers = {
  inspectionSummaries: () => SUMMARIES,
  listSourceSyncStatus: () => SUMMARIES.map(snapshot),
};
