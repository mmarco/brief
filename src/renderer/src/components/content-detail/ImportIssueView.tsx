import { Button } from '../ui/button';
import { Icon } from '../ui/Icon';
import { useState } from 'react';
import type { InspectionDetail } from '../../../../shared/web/sourceInspection';
import {
  recordImportIssues,
  safeImportIssueCopy,
  summaryImportIssues,
  type ImportIssue,
  type ImportSummaryFacts,
  type ImportIssueSource,
  conversationImportGap,
} from './importIssues';

export function ImportIssueView({
  source,
  issues,
  expanded = false,
}: {
  expanded?: boolean;
  source: ImportIssueSource;
  issues: readonly ImportIssue[];
}): JSX.Element | null {
  const [copyState, setCopyState] = useState('');
  if (!issues.length) return null;
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(safeImportIssueCopy(source, issues));
      setCopyState('Details copied.');
    } catch {
      setCopyState('Could not copy details.');
    }
  };
  if (expanded)
    return (
      <div className="import-issues__panel" data-testid="import-issues">
        {issues.map((issue) => (
          <div key={issue.code ?? issue.missing}>
            <p>{issue.reason}</p>
            <p>{issue.check}</p>
            <dl>
              {[
                ['Last attempt', issue.lastAttempt === null ? 'Unknown' : new Date(issue.lastAttempt).toLocaleString()],
                ['Saved', issue.saved],
                ['Missing', issue.missing],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
        <details>
          <summary>Technical details</summary>
          <pre>{safeImportIssueCopy(source, issues)}</pre>
        </details>
        <Button size="compact" variant="secondary" onClick={() => void copy()}>
          <Icon name="content_copy" size={16} />
          Copy details
        </Button>
        {copyState && <span role="status">{copyState}</span>}
      </div>
    );
  return (
    <details className="import-issues" data-testid="import-issues">
      <summary>
        {issues.length} {issues.length === 1 ? 'import issue' : 'import issues'}
      </summary>
      <div className="import-issues__body">
        {issues.map((issue, index) => (
          <div className="import-issues__item" key={`${issue.scope}:${issue.missing}:${index}`}>
            <p>
              <strong>Saved:</strong> {issue.saved}
            </p>
            <p>
              <strong>Missing:</strong> {issue.missing}
              {issue.count === null ? ' · Count unknown' : ''}
            </p>
            <p>
              <strong>Reason:</strong> {issue.reason}
            </p>
            <p>
              <strong>Last attempt:</strong>{' '}
              {issue.lastAttempt === null ? 'Unknown' : new Date(issue.lastAttempt).toLocaleString()}
            </p>
            <p>{issue.check}</p>
          </div>
        ))}
        <button type="button" onClick={() => void copy()}>
          Copy details
        </button>
        {copyState && <span role="status">{copyState}</span>}
      </div>
    </details>
  );
}

export function RecordImportIssues({ detail }: { detail: InspectionDetail }): JSX.Element | null {
  return <ImportIssueView source={detail.source} issues={recordImportIssues(detail)} />;
}

export function AccountImportIssues({ summary }: { summary: ImportSummaryFacts }): JSX.Element | null {
  return <ImportIssueView source={summary.source} issues={summaryImportIssues(summary)} />;
}

export function ConversationImportGap({
  source,
  missing,
}: {
  source: ImportIssueSource;
  missing: string;
}): JSX.Element {
  return <ImportIssueView source={source} issues={[conversationImportGap(source, missing)]} />;
}
