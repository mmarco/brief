import type { InspectionDetail, InspectionSummary, InspectionSource } from '../../../../shared/web/sourceInspection';
import { failureReason, failureWhat } from '../../../../shared/web/sourceFailureCopy';
import { isFailureCode } from '../../../../shared/web/sourceFailureCodes';

export interface ImportIssue {
  scope: 'record' | 'account' | 'conversation';
  saved: string;
  missing: string;
  reason: string;
  check: string;
  count: number | null;
  lastAttempt: number | null;
  code: string | null;
}

export type ImportIssueSource = InspectionSource | 'teams';
const sourceCheck: Record<ImportIssueSource, string> = {
  gmail: 'Check this message in Gmail.',
  'apple-mail': 'Check this message in Mail.',
  'outlook-mail': 'Check this message in Outlook.',
  imessage: 'Check this conversation in Messages.',
  whatsapp: 'Check this chat in WhatsApp.',
  slack: 'Check this conversation in Slack.',
  teams: 'Check this conversation in Teams.',
  'google-calendar': 'Check this event in Google Calendar.',
  'apple-calendar': 'Check this event in Calendar.',
  'google-drive': 'Check this file in Google Drive.',
  'apple-notes': 'Check this note in Notes.',
  obsidian: 'Check this note in Obsidian.',
};

export function conversationImportGap(source: ImportIssueSource, missing: string): ImportIssue {
  return {
    scope: 'conversation',
    saved: 'Held messages',
    missing,
    reason: 'The cause is unknown.',
    check: sourceCheck[source],
    count: null,
    lastAttempt: null,
    code: null,
  };
}

type MediaState = { state: string; code?: string | null };
function attachments(detail: InspectionDetail): readonly MediaState[] {
  return 'attachments' in detail && Array.isArray(detail.attachments)
    ? detail.attachments.flatMap((item) =>
        'state' in item
          ? [{ state: item.state, code: 'error' in item && isFailureCode(item.error) ? item.error : null }]
          : [],
      )
    : [];
}

/** The detail contains facts about a saved record. An absent record is never inferred here. */
export function recordImportIssues(detail: InspectionDetail): ImportIssue[] {
  const unavailable = attachments(detail).filter((item) => ['failed', 'missing', 'unavailable'].includes(item.state));
  return recordImportIssuesFromFacts(
    detail.source,
    detail.bodyStatus,
    unavailable.length,
    Boolean(detail.bodyMd),
    null,
    unavailable.length === 1 ? unavailable[0]?.code : null,
  );
}

export function recordImportIssuesFromFacts(
  source: InspectionSource,
  body: InspectionDetail['bodyStatus'],
  unavailableCount: number,
  savedBody = false,
  lastAttempt: number | null = null,
  mediaCode?: string | null,
): ImportIssue[] {
  const issues: ImportIssue[] = [];
  if (body === 'failed' || body === 'partial' || body === 'encrypted') {
    issues.push({
      scope: 'record',
      saved: 'Record metadata' + (savedBody ? ' and some body text' : ''),
      missing: body === 'partial' ? 'Part of the body' : 'Body',
      reason: body === 'encrypted' ? 'The source body is encrypted.' : 'Cause unknown.',
      check: sourceCheck[source],
      count: 1,
      lastAttempt: null,
      code: body,
    });
  }
  if (unavailableCount) {
    const safeCode = isFailureCode(mediaCode) ? mediaCode : null;
    issues.push({
      scope: 'record',
      saved: 'Record metadata and available parts',
      missing: unavailableCount === 1 ? '1 attachment' : `${unavailableCount} attachments`,
      reason: safeCode ? (failureReason(safeCode) ?? failureWhat(safeCode)) : 'Cause unknown.',
      check: sourceCheck[source],
      count: unavailableCount,
      lastAttempt,
      code: safeCode ?? 'attachment-unavailable',
    });
  }
  return issues;
}

/** Coverage facts belong to the account. None of these imply a missing record. */
export type ImportSummaryFacts = Pick<InspectionSummary, 'source' | 'count' | 'phase'> &
  Partial<InspectionSummary> & { errorCode?: string | null };
export function summaryImportIssues(summary: ImportSummaryFacts): ImportIssue[] {
  const issues: ImportIssue[] = [];
  const code = summary.errorCode ?? summary.failureCode;
  if (
    summary.phase === 'error' ||
    summary.phase === 'interrupted' ||
    summary.cleanupError ||
    summary.errorCode ||
    summary.failureCode
  ) {
    issues.push(accountIssue(summary, 'Import coverage incomplete', null, code));
  }
  const counts: [string, number | null | undefined][] = [
    ['Notes that could not be read', summary.failedCount],
    ['Incomplete bodies', summary.pendingBodies],
    ['Attachments needing attention', summary.failedAttachments],
    ['Unavailable attachments', summary.unavailableAttachments],
    ['Messages with unknown attachment coverage', summary.unknownAttachmentMessages],
    ['Messages with no received date', summary.excludedUnknownDateCount],
    ['Conversations refused by Slack', summary.slack?.refused?.count],
    ['Chats whose older history failed', summary.history?.failed],
  ];
  for (const [missing, count] of counts) if (count) issues.push(accountIssue(summary, missing, count));
  return issues;
}
function accountIssue(
  summary: ImportSummaryFacts,
  missing: string,
  count: number | null,
  error?: string | null,
): ImportIssue {
  const code = error && isFailureCode(error) ? error : null;
  return {
    scope: 'account',
    saved: `${summary.count.toLocaleString()} stored items`,
    missing,
    reason: code ? (failureReason(code) ?? failureWhat(code)) : 'Cause unknown.',
    check: sourceCheck[summary.source],
    count,
    lastAttempt: null,
    code,
  };
}

/** Build diagnostic text from explicit safe fields. Do not serialize a source object or raw error. */
export function safeImportIssueCopy(source: ImportIssueSource, issues: readonly ImportIssue[]): string {
  return [
    'Brief import details',
    `Source: ${source}`,
    ...issues.flatMap((issue, index) => [
      `Issue ${index + 1}: ${issue.code ?? 'unknown'}`,
      `Scope: ${issue.scope}`,
      `Known count: ${issue.count ?? 'unknown'}`,
      `Last attempt: ${issue.lastAttempt ?? 'unknown'}`,
    ]),
  ].join('\n');
}
