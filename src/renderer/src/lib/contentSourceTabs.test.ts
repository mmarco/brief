import { expect, it } from 'vitest';
import {
  INSPECTION_SOURCES,
  type InspectionSource,
  type InspectionSummary,
} from '../../../shared/web/sourceInspection';
import { contentSourceTabs, hasContentTab } from './contentSourceTabs';

const none = (source: InspectionSource): InspectionSummary => ({
  source,
  accountId: null,
  label: source,
  count: 0,
  enabled: false,
  phase: 'not-imported',
  lastSuccess: null,
  lowerBound: null,
  pendingBodies: 0,
  pendingAttachments: 0,
  failedAttachments: 0,
});
const account = (source: InspectionSource, phase = 'complete'): InspectionSummary => ({
  ...none(source),
  accountId: `${source}-1`,
  count: 3,
  enabled: true,
  phase,
});

it('every Content source with only its no-account summary is named, not tabbed', () => {
  const summaries = INSPECTION_SOURCES.map(none);
  for (const source of INSPECTION_SOURCES) expect(hasContentTab(source, summaries)).toBe(false);
  const { tabs, notConnected } = contentSourceTabs(summaries, true, 'gmail');
  // The selected source keeps its tab, so a deep link still opens it.
  expect(tabs).toEqual(['gmail']);
  expect(notConnected).toEqual(INSPECTION_SOURCES.filter((source) => source !== 'gmail'));
});

it('tabs sources with an account, retained data or a state that asks the user to act', () => {
  const summaries = [
    account('gmail'),
    account('imessage', 'importing'),
    { ...account('obsidian'), enabled: false },
    // Google Calendar access not granted on a Google account: no account of its own yet, but a state to act on.
    { ...none('google-calendar'), phase: 'access-not-granted' },
    // Apple Calendar available but not connected: an account listed, not enabled.
    { ...none('apple-calendar'), accountId: 'calendar-account:icloud', label: 'iCloud' },
    { ...none('whatsapp'), phase: 'cleanup-pending' },
    none('apple-mail'),
    none('apple-notes'),
    none('google-drive'),
    none('slack'),
    none('outlook-mail'),
  ];
  const { tabs, notConnected } = contentSourceTabs(summaries, true, 'gmail');
  expect(tabs).toEqual(
    INSPECTION_SOURCES.filter((source) =>
      ['gmail', 'imessage', 'obsidian', 'google-calendar', 'apple-calendar', 'whatsapp'].includes(source),
    ),
  );
  expect(notConnected).toEqual(
    INSPECTION_SOURCES.filter((source) =>
      ['apple-mail', 'apple-notes', 'google-drive', 'slack', 'outlook-mail'].includes(source),
    ),
  );
});

it('shows every source until the summaries are read', () => {
  expect(contentSourceTabs([], false, 'gmail')).toEqual({ tabs: [...INSPECTION_SOURCES], notConnected: [] });
});
