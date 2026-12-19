import { expect, it } from 'vitest';
import {
  recordImportIssuesFromFacts,
  conversationImportGap,
  recordImportIssues,
  safeImportIssueCopy,
  summaryImportIssues,
} from './importIssues';
import type { InspectionDetail, InspectionSummary } from '../../../../shared/web/sourceInspection';

const detail = (source: InspectionDetail['source'], bodyStatus: InspectionDetail['bodyStatus']) =>
  ({
    id: 'provider:private',
    source,
    accountId: 'secret-account',
    title: 'Private title',
    preview: 'Private body',
    timestamp: 100,
    bodyMd: 'Private body',
    bodyStatus,
    enabled: true,
    fields: [{ label: 'token', value: 'secret' }],
  }) as InspectionDetail;

it.each([
  'gmail',
  'apple-mail',
  'outlook-mail',
  'imessage',
  'whatsapp',
  'slack',
  'google-calendar',
  'apple-calendar',
  'google-drive',
  'apple-notes',
  'obsidian',
] as const)('explains a failed body for %s without copying private values', (source) => {
  const issues = recordImportIssues(detail(source, 'failed'));
  expect(issues[0]?.missing).toMatch(/body/i);
  expect(issues[0]?.reason).toMatch(/unknown/i);
  const copy = safeImportIssueCopy(source, issues);
  expect(copy).toContain(source);
  expect(copy).not.toMatch(/Private|secret|provider:/);
});

it('treats an empty body as valid and distinguishes media that is unavailable', () => {
  expect(recordImportIssues(detail('gmail', 'source-empty'))).toEqual([]);
  const withMedia = {
    ...detail('gmail', 'source-empty'),
    attachments: [{ state: 'unavailable', error: 'private error', filename: 'private.pdf' }],
  } as unknown as InspectionDetail;
  expect(recordImportIssues(withMedia)[0]?.missing).toMatch(/attachment/i);
  expect(safeImportIssueCopy('gmail', recordImportIssues(withMedia))).not.toMatch(/private/i);
});

it('keeps account gaps at their known count and never invents a record count', () => {
  const summary = {
    source: 'slack',
    phase: 'interrupted',
    failedAttachments: 0,
    pendingBodies: 0,
    pendingAttachments: 0,
    count: 5,
    enabled: false,
    lastSuccess: null,
    accountId: 'private',
    label: 'Private account',
  } as InspectionSummary;
  const issues = summaryImportIssues(summary);
  expect(issues[0]?.count).toBeNull();
  expect(safeImportIssueCopy('slack', issues)).not.toMatch(/Private|private/);
});

it('keeps a missing conversation original separate from a synthetic message', () => {
  const issue = conversationImportGap('teams', 'Original post');
  expect(issue.scope).toBe('conversation');
  expect(issue.count).toBeNull();
  expect(issue.lastAttempt).toBeNull();
  expect(issue.reason).toMatch(/unknown/i);
  expect(safeImportIssueCopy('teams', [issue])).toContain('Known count: unknown');
});

it('only exposes recognized media failure codes', () => {
  const known = recordImportIssuesFromFacts('whatsapp', 'ok', 1, true, 42, 'whatsapp-media-unavailable');
  expect(known[0]?.code).toBe('whatsapp-media-unavailable');
  expect(known[0]?.reason).not.toBe('Cause unknown.');
  const hidden = recordImportIssuesFromFacts('slack', 'ok', 1, true, 42, 'private/path');
  expect(safeImportIssueCopy('slack', hidden)).not.toContain('private');
});
