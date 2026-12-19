import { SourceLogo } from '../components/ui/SourceLogo';
import { Button } from '../components/ui/button';
import { brief } from '../lib/brief.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CONTENT_SOURCE_LABELS } from '../components/content/sourceLabels.js';
import { useLocation } from 'react-router-dom';
import { DrilldownLink as Link, RootLink } from '../components/NavigationLink.js';
import { useNavigationSearchParams } from '../lib/navigationHistoryContext.js';
import {
  INSPECTION_SOURCES,
  type AccountContentResult,
  type InspectionItem,
  type InspectionSource,
  type InspectionSummary,
} from '../../../shared/web/sourceInspection';
import { isBrandId } from '../../../shared/web/sourceBrands';
import { contentHref } from '../lib/openContent';
import { SourceFreshness } from '../components/SourceFreshness';
import { useInspectedList } from '../hooks/useInspectedList';
import { useSourceDataChanged } from '../lib/useSourceDataChanged';
import { RecordRowContent, recordRowClass } from '../components/RecordRow';
import { ScopeTabs } from '../components/ui/scope-tabs';
import { RowBadges } from '../components/content/RowBadges';
import { PageControls } from '../components/PageControls';
import {
  LIST_PAGE_SIZE,
  createPositionStore,
  useCursorPages,
  useListVisit,
  useSavedPosition,
} from '../lib/useCursorPages';
import { usePageFocus } from '../lib/usePageFocus';
import { useVisitRowAnchor } from '../lib/useVisitRowAnchor.js';
import { formatDay, formatListDate, formatRecordDate } from '../lib/listDate.js';
import { BACKFILL_WINDOW_OPTIONS } from '../../../shared/web/backfillWindow.js';
import { SLACK_DELETIONS_NOTE, slackRefusedLine } from '../../../shared/web/slack.js';
import { failureReason, failureWhat, sourceFailureText } from '../../../shared/web/sourceFailureCopy.js';
import { contentSourceTabs } from '../lib/contentSourceTabs';
import { StatusMark, type StatusMarkKind } from '../components/StatusMark';
import { assertNever } from '../../../shared/web/assertNever';
import { AccountImportIssues, ImportIssueView } from '../components/content-detail/ImportIssueView';
import { recordImportIssuesFromFacts } from '../components/content-detail/importIssues';
import { accumulatePurges, purgeReaches, useSourceEvidencePurged } from '../lib/sourceEvidencePurge.js';
import type { SourceEvidencePurge } from '../../../shared/web/sourceLifecycle.js';
const phaseLabels: Record<string, string> = {
  complete: 'Import complete',
  importing: 'Import incomplete',
  retained: 'Imported data kept',
  interrupted: 'Import interrupted',
  'not-imported': 'Not imported',
  'cleanup-pending': 'Cleanup pending',
  error: 'Import needs attention',
};
/** The coverage line's Status Mark (docs/DESIGN.md "Status Mark"). */
function coverageKind(summary: InspectionSummary): StatusMarkKind {
  if (summary.vaultAccess === 'permission-needed') return 'need';
  if (summary.phase === 'error' || summary.cleanupError || summary.slack?.sessionLost) return 'err';
  if (!summary.enabled) return 'off';
  return summary.phase === 'complete' ? 'on' : 'busy';
}
/** Details open by themselves whenever the coverage holds something the user must see or act on. */
export function coverageNeedsUser(summary: InspectionSummary): boolean {
  return (
    coverageKind(summary) !== 'on' ||
    summary.failedAttachments > 0 ||
    !!summary.unknownAttachmentMessages ||
    !!summary.excludedUnknownDateCount ||
    !!summary.slack?.pausedUntil ||
    !!summary.slack?.refused?.count ||
    summary.slack?.selected === 0
  );
}
export function ContentBrowserPage(): JSX.Element {
  const [params] = useNavigationSearchParams();
  if (params.has('scopeBrand') || params.has('scopeAccount')) return <ScopedContentBrowserPage />;
  return <UnscopedContentBrowserPage />;
}

const scopedPositions = createPositionStore(16);
const EMPTY_ISSUES: AccountContentResult['issues'] = { rows: [], total: 0, nextCursor: null };

function ScopedContentBrowserPage(): JSX.Element {
  const [params, setParams] = useNavigationSearchParams();
  const location = useLocation();
  const visit = useListVisit();
  const brand = params.get('scopeBrand');
  const accountKey = params.get('scopeAccount');
  const sourceParam = params.get('source');
  const source =
    sourceParam === 'all' || INSPECTION_SOURCES.includes(sourceParam as InspectionSource)
      ? (sourceParam as InspectionSource | 'all')
      : sourceParam === null
        ? 'all'
        : null;
  const scopeKey = JSON.stringify([brand, accountKey, source, visit]);
  const current = useRef(scopeKey);
  current.current = scopeKey;
  const [held, setHeld] = useState<{ key: string; result: AccountContentResult } | null>(null);
  const result = held?.key === scopeKey ? held.result : null;
  const [contentView, setContentView] = useState<'records' | 'issues'>(
    params.get('view') === 'issues' ? 'issues' : 'records',
  );
  const [issuePages, setIssuePages] = useState<{
    key: string;
    index: number;
    pages: AccountContentResult['issues'][];
  } | null>(null);
  const [selectedIssue, setSelectedIssue] = useState<string | null>(null);
  const [issueError, setIssueError] = useState('');
  const [issueLoading, setIssueLoading] = useState(false);
  const issuePage =
    issuePages?.key === scopeKey ? issuePages.pages[issuePages.index] : (result?.issues ?? EMPTY_ISSUES);
  const issueRow = issuePage?.rows.find((row) => row.recordId === selectedIssue) ?? issuePage?.rows[0];
  useEffect(() => {
    setContentView(params.get('view') === 'issues' ? 'issues' : 'records');
    setSelectedIssue(null);
    setIssueError('');
    setIssuePages(null);
    setIssueLoading(false);
  }, [scopeKey]);
  const nextIssuePage = async (): Promise<void> => {
    if (issueLoading || !result || !issuePage?.nextCursor) return;
    if (!isBrandId(brand) || !accountKey || source === null) return;
    if (issuePages?.key === scopeKey && issuePages.pages[issuePages.index + 1]) {
      setIssuePages({ ...issuePages, index: issuePages.index + 1 });
      setSelectedIssue(null);
      return;
    }
    setIssueLoading(true);
    setIssueError('');
    try {
      const next = await brief().readAccountContent({
        brand,
        key: accountKey,
        source,
        limit: LIST_PAGE_SIZE,
        issueCursor: issuePage.nextCursor,
      });
      if (current.current !== scopeKey) return;
      const previous = issuePages?.key === scopeKey ? issuePages.pages : [result.issues];
      setIssuePages({ key: scopeKey, index: previous.length, pages: [...previous, next.issues] });
      setSelectedIssue(null);
    } catch {
      if (current.current === scopeKey) setIssueError('Could not load the next issue page.');
    } finally {
      if (current.current === scopeKey) setIssueLoading(false);
    }
  };
  const read = useCallback(
    async (cursor: string | null, lane: 'foreground' | 'background' = 'foreground') => {
      if (!isBrandId(brand) || !accountKey || source === null) return { items: [], nextCursor: null };
      const response = await brief(lane).readAccountContent({
        brand,
        key: accountKey,
        source,
        limit: LIST_PAGE_SIZE,
        ...(cursor ? { cursor } : {}),
      });
      if (current.current === scopeKey) setHeld({ key: scopeKey, result: response });
      return { items: response.page.rows, nextCursor: response.page.nextCursor };
    },
    [brand, accountKey, source, scopeKey],
  );
  const slot = `${location.key}|${scopeKey}`;
  const pages = useCursorPages<InspectionItem>({
    key: scopeKey,
    read,
    enabled: !!brand && !!accountKey && source !== null,
    restore: scopedPositions.get(slot),
  });
  useSourceDataChanged(
    useCallback(
      (change) => {
        if (
          !held ||
          held.key !== scopeKey ||
          !held.result.members.some((member) => member.accountId === change.accountId)
        )
          return;
        if (change.removal) setHeld(null);
        setIssuePages(null);
        setSelectedIssue(null);
        pages.refresh();
      },
      [held, scopeKey, pages.refresh],
    ),
  );
  useEffect(() => {
    if (
      (result?.state !== 'available' && result?.state !== 'retained') ||
      result.sources.length ||
      !result.cards.length
    )
      return;
    const first = result.cards[0];
    if (!first) return;
    const next = new URLSearchParams(params);
    next.set('tab', first.source === 'apple-contacts' ? 'apple-cards' : 'google-cards');
    setParams(next, { replace: true });
  }, [result, params, setParams]);
  const { remember } = useSavedPosition(scopedPositions, slot, pages);
  const listRef = useRef<HTMLOListElement>(null);
  usePageFocus(listRef, pages.turns, pages.restoredFocusId, pages.rows.length);
  useVisitRowAnchor(
    listRef,
    visit,
    `content-scope:${brand}:${accountKey}:${source}`,
    pages.loaded && !pages.error,
    `${pages.index}:${pages.rows.map((row) => row.id).join('\u0000')}`,
  );
  const selectSource = (nextSource: string): void => {
    const next = new URLSearchParams(params);
    next.set('source', nextSource);
    next.delete('tab');
    next.delete('record');
    setParams(next);
  };
  const selectCards = (): void => {
    const first = result?.cards[0];
    if (!first) return;
    const next = new URLSearchParams(params);
    next.set('tab', first.source === 'apple-contacts' ? 'apple-cards' : 'google-cards');
    next.delete('record');
    setParams(next);
  };
  const selectAccount = (key: string): void => {
    const next = new URLSearchParams(params);
    next.set('scopeAccount', key);
    next.delete('source');
    next.delete('record');
    setParams(next);
  };
  const settings = `/settings/${brand ?? ''}?account=${encodeURIComponent(accountKey ?? '')}`;
  const appleName: Partial<Record<InspectionSource, string>> = {
    'apple-mail': 'Apple Mail',
    'apple-calendar': 'Apple Calendar',
    imessage: 'Apple Messages',
    'apple-notes': 'Apple Notes',
  };
  const brandLabel =
    brand === 'apple' && result?.sources[0]
      ? (appleName[result.sources[0]] ?? 'Apple')
      : brand === 'whatsapp'
        ? 'WhatsApp'
        : brand
          ? `${brand[0]?.toUpperCase()}${brand.slice(1)}`
          : 'Account';
  const shortSource = (item: InspectionSource): string =>
    ({
      'apple-mail': 'Mail',
      'outlook-mail': 'Outlook Mail',
      'apple-calendar': 'Calendar',
      'google-calendar': 'Calendar',
      'google-drive': 'Drive',
      'apple-notes': 'Notes',
      imessage: 'Messages',
      whatsapp: 'Messages',
      obsidian: 'Notes',
      gmail: 'Gmail',
      slack: 'Messages',
      teams: 'Teams',
    })[item];
  const coverageRows = result?.summaries.filter((summary) => source === 'all' || source === summary.source) ?? [];
  const lastCheck = Math.max(0, ...coverageRows.map((summary) => summary.lastSuccess ?? 0));
  const coverageCode = coverageRows.find((summary) => summary.errorCode)?.errorCode;
  // The failure in plain words from the catalog, never its code (make-source-imports-resilient D11).
  const coverageError = coverageCode
    ? capitalFirst(failureReason(coverageCode) ?? failureWhat(coverageCode))
    : undefined;
  const coverageStatus = coverageRows.every((summary) => !summary.enabled)
    ? 'Disconnected'
    : (coverageError ?? (coverageRows.length === 1 ? coverageRows[0]?.phase : `${coverageRows.length} sources`));
  return (
    <main className="page content-browser content-browser--scoped">
      {!brand || !accountKey || !isBrandId(brand) || source === null || result?.state === 'missing' ? (
        <p role="status">This account is no longer available in Content.</p>
      ) : result?.state === 'outside-mode' ? (
        <p role="status">This account is outside the current account mode.</p>
      ) : result?.state === 'pending-removal' ? (
        <p role="status">This account is being removed. Its records are unavailable until cleanup finishes.</p>
      ) : result ? (
        <>
          <div className="content-scope__account">
            <span>Account · {brandLabel}</span>
            <div className="content-scope__choices" role="group" aria-label={`${brandLabel} accounts`}>
              {result.accounts.map((choice) => (
                <button
                  type="button"
                  key={choice.key}
                  className={
                    choice.key === accountKey
                      ? 'content-scope__choice content-scope__choice--active'
                      : 'content-scope__choice'
                  }
                  aria-pressed={choice.key === accountKey}
                  aria-label={`${choice.label}, ${choice.key === accountKey ? 'selected' : 'select'}, account key ${choice.key}`}
                  onClick={() => selectAccount(choice.key)}
                >
                  <span className="content-scope__mark" aria-hidden="true">
                    {choice.key === accountKey ? '✓' : ''}
                  </span>{' '}
                  {choice.label} <span aria-hidden="true">⌄</span>
                </button>
              ))}
            </div>
          </div>
          <ScopeTabs
            label="Account sources"
            className="content-scope__sources"
            tabClassName="content-scope__source"
            tabs={[
              ...(result.sources.length > 1 ? ['all', ...result.sources] : result.sources).map((item) => ({
                id: item,
                label: item === 'all' ? 'All sources' : shortSource(item as InspectionSource),
              })),
              ...(result.cards.length ? [{ id: 'contacts', label: 'Contacts' }] : []),
            ]}
            selected={source === 'all' && result.sources.length === 1 ? result.sources[0]! : source}
            onSelect={(item) => (item === 'contacts' ? selectCards() : selectSource(item))}
          />
          {result.state === 'retained' ? (
            <p role="status" className="content-scope__retained">
              Disconnected · retained data remains available.
            </p>
          ) : null}
          {coverageRows.length ? (
            <div className="content-scope__coverage">
              <span aria-hidden="true">▪</span>{' '}
              <strong>{source === 'all' ? 'All sources' : shortSource(source as InspectionSource)}</strong> ·{' '}
              {result.total.toLocaleString()} stored items · {coverageStatus} ·{' '}
              {lastCheck ? `Checked ${formatListDate(lastCheck, false, Date.now())}` : 'Never checked'}
            </div>
          ) : null}
          {coverageRows.map((row) => (
            <AccountImportIssues key={`${row.source}:${row.accountId ?? ''}`} summary={row} />
          ))}
          <div role="tablist" aria-label="Account content views" className="content-scope__view-tabs">
            <button
              type="button"
              role="tab"
              aria-selected={contentView === 'records'}
              onClick={() => setContentView('records')}
            >
              Records
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={contentView === 'issues'}
              onClick={() => setContentView('issues')}
            >
              Import issues · {(result.issues?.total ?? 0).toLocaleString()}
            </button>
          </div>
          {result.cards.length && !result.sources.length ? (
            <p>Imported cards are available in this account. Select the applicable cards tab above.</p>
          ) : null}
          <div id="content-panel" className="content-browser__panel">
            {contentView === 'issues' ? (
              <div className="content-scope__issues" role="tabpanel" aria-label="Import issues">
                <div className="content-scope__issue-list">
                  {issuePage?.rows.length ? (
                    issuePage.rows.map((row) => (
                      <button
                        type="button"
                        key={row.recordId}
                        className="content-scope__issue-row"
                        aria-pressed={issueRow?.recordId === row.recordId}
                        onClick={() => setSelectedIssue(row.recordId)}
                      >
                        <SourceLogo source={row.source} />
                        <strong>{row.title || row.preview || CONTENT_SOURCE_LABELS[row.source]}</strong>
                        <small>
                          {CONTENT_SOURCE_LABELS[row.source]}{' '}
                          <span>
                            {row.bodyStatus === 'encrypted'
                              ? 'Encrypted body'
                              : row.bodyStatus === 'partial' || row.bodyStatus === 'failed'
                                ? 'Body incomplete'
                                : 'Saved without attachment'}
                          </span>
                        </small>
                        <time>{row.timestamp === null ? 'Date unknown' : formatRecordDate(row.timestamp, false)}</time>
                      </button>
                    ))
                  ) : (
                    <p>No identifiable import issues in this account.</p>
                  )}
                  {issuePages?.key === scopeKey && issuePages.index > 0 ? (
                    <Button onClick={() => setIssuePages({ ...issuePages, index: issuePages.index - 1 })}>
                      Previous issues
                    </Button>
                  ) : null}
                  {issuePage?.nextCursor ? (
                    <Button disabled={issueLoading} onClick={() => void nextIssuePage()}>
                      Next issues
                    </Button>
                  ) : null}
                  {issueError ? <p role="alert">{issueError}</p> : null}
                </div>
                {issueRow ? (
                  <aside className="content-scope__issue-detail">
                    <h2>
                      {issueRow.bodyStatus === 'encrypted'
                        ? 'Encrypted body'
                        : issueRow.bodyStatus === 'partial' || issueRow.bodyStatus === 'failed'
                          ? 'Body incomplete'
                          : 'Attachment unavailable'}
                    </h2>
                    <p className="content-scope__issue-meta">
                      <SourceLogo source={issueRow.source} /> {issueRow.title || CONTENT_SOURCE_LABELS[issueRow.source]}
                    </p>
                    <ImportIssueView
                      expanded
                      key={issueRow.recordId}
                      source={issueRow.source}
                      issues={recordImportIssuesFromFacts(
                        issueRow.source,
                        issueRow.bodyStatus,
                        issueRow.mediaUnavailableCount,
                        false,
                        issueRow.lastAttempt,
                        issueRow.mediaFailureCode,
                      )}
                    />
                    <Link to={contentHref(issueRow.recordId) + location.search}>Open saved record</Link>
                  </aside>
                ) : null}
              </div>
            ) : (
              <>
                {!pages.loading && pages.loaded && pages.rows.length === 0 ? (
                  <p className="muted">No imported records for this account.</p>
                ) : null}
                <ol
                  ref={listRef}
                  tabIndex={-1}
                  aria-label={`${brandLabel} account items`}
                  className="content-scope__list"
                  data-testid="content-list"
                >
                  {pages.rows.map((row) => (
                    <li key={row.id} data-row-id={row.id} onClickCapture={() => remember(row.id)}>
                      <Link
                        to={contentHref(row.id) + location.search}
                        state={{ fromContent: true, returnTo: location.pathname + location.search }}
                        className="content-scope__row"
                      >
                        <span>
                          <strong>{row.title || row.label || '(No title)'}</strong>
                          <small>{shortSource(row.source)}</small>
                        </span>
                        <time>
                          {row.timestamp === null
                            ? 'Date not recorded'
                            : new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(
                                row.timestamp,
                              )}
                        </time>
                      </Link>
                    </li>
                  ))}
                </ol>
                {pages.hasNext || pages.hasPrevious ? (
                  <PageControls
                    index={pages.index}
                    pageSize={LIST_PAGE_SIZE}
                    rowCount={pages.rows.length}
                    total={result.total}
                    hasPrevious={pages.hasPrevious}
                    hasNext={pages.hasNext}
                    loading={pages.loading}
                    onPrevious={pages.previous}
                    onNext={pages.next}
                    label="Account items"
                    noun="items"
                  />
                ) : null}
              </>
            )}
          </div>
        </>
      ) : (
        <p role="status">Loading content…</p>
      )}
      {pages.error ? (
        <p role="alert">
          {pages.error} <Button onClick={pages.retry}>Retry</Button>
        </p>
      ) : null}
      <RootLink className="content-scope__back" to={settings}>
        ← Back to account
      </RootLink>
    </main>
  );
}

function UnscopedContentBrowserPage(): JSX.Element {
  // Content reads committed source rows while an import is running.
  const [params, setParams] = useNavigationSearchParams(),
    location = useLocation();
  const visit = useListVisit();
  const list = useInspectedList(params.get('source'), params.get('account'), visit, visit);
  const { source, summaries, accounts, summary, account, error, setError, reload, pages } = list;
  const listRef = useRef<HTMLOListElement>(null);
  // Delete from Brief accepted in any window hides the record here at once; the list's own re-read follows.
  const [purged, setPurged] = useState<SourceEvidencePurge>({ recordIds: [], accountIds: [] });
  useSourceEvidencePurged((change) => setPurged((old) => accumulatePurges(old, change)));
  const rows = list.rows.filter((row) => !purgeReaches(purged, row.id, row.accountId));
  usePageFocus(listRef, pages.turns, list.restoreFocusId, list.rows.length);
  useVisitRowAnchor(
    listRef,
    visit,
    `content:${source}:${account ?? ''}`,
    list.ready && !pages.error,
    `${pages.index}:${list.rows.map((row) => row.id).join('\u0000')}`,
  );
  const [importingSource, setImportingSource] = useState<InspectionSource | null>(null);
  const sourceTabs = contentSourceTabs(summaries, list.summariesReady, source);
  const reimport = async (): Promise<void> => {
    setImportingSource(source);
    setError('');
    try {
      const result = await brief().connectConnector(source);
      if (result.status !== 'connected') setError(result.error ?? 'Import did not complete');
      reload();
    } catch (e) {
      setError(String(e));
    } finally {
      setImportingSource(null);
    }
  };
  return (
    <main className="page content-browser content-browser--general">
      <ScopeTabs
        label="Content sources"
        className="content-browser__sources"
        selected={source}
        onSelect={(s) => setParams({ source: s })}
        idPrefix="content-tab"
        controls="content-panel"
        tabs={sourceTabs.tabs.map((s) => ({
          id: s,
          label: CONTENT_SOURCE_LABELS[s],
          count: summaries
            .filter((x) => x.source === s)
            .reduce((n, x) => n + x.count, 0)
            .toLocaleString(),
          testId: `content-source-${s}`,
        }))}
      />
      {/* Sources with no account and nothing to act on are named once, not tabbed at 0 (content-inspection "Content source navigation"). */}
      {sourceTabs.notConnected.length ? (
        <p className="content-browser__not-connected" data-testid="content-not-connected">
          Not connected:{' '}
          {new Intl.ListFormat('en-GB', { style: 'long', type: 'conjunction' }).format(
            sourceTabs.notConnected.map((s) => CONTENT_SOURCE_LABELS[s]),
          )}
          . <RootLink to="/settings">Connect in Settings</RootLink>
        </p>
      ) : null}
      {/* What the source tabs change: the selected source's coverage and records. */}
      <div
        id="content-panel"
        role="tabpanel"
        aria-labelledby={`content-tab-${source}`}
        className="content-browser__panel"
      >
        <div className="content-browser__toolbar">
          {accounts.length > 0 ? (
            <label className="content-browser__account">
              Account{' '}
              <select value={account} onChange={(e) => setParams({ source, account: e.target.value })}>
                {accounts.map((a) => (
                  <option key={a.accountId} value={a.accountId ?? ''}>
                    {a.label} · {a.count.toLocaleString()} items
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <span />
          )}
        </div>
        <SourceFreshness
          rows={list.syncStatuses.rows.filter(
            (row) => row.source === source && (!account || row.accountId === account),
          )}
          stale={list.syncStatuses.stale}
        />
        {list.summariesStale ? (
          <p role="status">
            Import coverage is temporarily unavailable; the figures below are from the last successful check.
          </p>
        ) : null}
        {summary ? (
          <section className="content-browser__coverage" aria-label="Import coverage">
            {/* One line: state, account, count and phase, with Refresh; the rest behind Details, open whenever something needs the user. */}
            <div className="content-browser__coverage-line">
              <StatusMark kind={coverageKind(summary)}>
                <strong>{summary.label}</strong>
              </StatusMark>
              <span>
                <strong>{summary.count.toLocaleString()} stored items</strong> ·{' '}
                {summary.deletedAtSourceCount
                  ? `${summary.deletedAtSourceCount.toLocaleString()} deleted at source, kept in Brief · `
                  : ''}
                {summary.enabled ? 'Connected' : 'Disconnected'}
                {[
                  'gmail',
                  'apple-mail',
                  'outlook-mail',
                  'apple-notes',
                  'imessage',
                  'google-calendar',
                  'google-drive',
                  'apple-calendar',
                  'whatsapp',
                  'obsidian',
                ].includes(source)
                  ? ` · ${phaseLabels[summary.phase] ?? 'Import status unavailable'}`
                  : ''}
              </span>
              <Button variant="secondary" size="compact" type="button" onClick={reload}>
                Refresh
              </Button>
            </div>
            <details className="content-browser__details" open={coverageNeedsUser(summary)}>
              <summary>Details</summary>
              <AccountImportIssues key={`${summary.source}:${summary.accountId ?? ''}`} summary={summary} />
              {(() => {
                switch (source) {
                  case 'gmail':
                  case 'apple-mail':
                  case 'apple-notes':
                    return (
                      <>
                        <p>
                          {source === 'apple-notes' ? (
                            'Notes are read locally. Rich attachments and some table content may be incomplete.'
                          ) : (
                            <>
                              {summary.lowerBound ? `Import window starts ${formatDay(summary.lowerBound)}. ` : ''}New
                              spam and trash are excluded.
                            </>
                          )}
                        </p>
                        <p>
                          {summary.pendingBodies} bodies incomplete
                          {source === 'apple-notes'
                            ? ''
                            : ` · ${summary.pendingAttachments} attachments pending · ${summary.failedAttachments} attachments need attention`}
                        </p>
                        {summary.excludedUnknownDateCount ? (
                          <p>
                            {summary.excludedUnknownDateCount} messages excluded because their received date is missing.
                          </p>
                        ) : null}
                        {summary.unknownAttachmentMessages ? (
                          <p>
                            Attachment coverage is unknown for {summary.unknownAttachmentMessages} messages. Download
                            missing messages in Mail, then reimport.
                          </p>
                        ) : null}
                        {summary.phase === 'importing' ? (
                          <p>Import in progress or interrupted. The list contains committed items so far.</p>
                        ) : null}
                        {(!summary.enabled && summary.phase !== 'cleanup-pending') ||
                        source === 'apple-mail' ||
                        source === 'apple-notes' ? (
                          <Button disabled={importingSource !== null} onClick={() => void reimport()}>
                            {importingSource === source
                              ? 'Importing…'
                              : `${summary.accountId ? 'Reimport' : 'Import'} ${CONTENT_SOURCE_LABELS[source]}`}
                          </Button>
                        ) : null}
                      </>
                    );
                  case 'imessage':
                    return (
                      <>
                        <p>
                          {summary.lowerBound ? `Import window starts ${formatDay(summary.lowerBound)}. ` : ''}Messages
                          deleted in Messages.app stay here until you delete imported data.
                        </p>
                        <p data-testid="messages-attachments">
                          {summary.storedAttachments ?? 0} attachments copied · {summary.pendingAttachments} pending ·{' '}
                          {summary.unavailableAttachments ?? 0} not on this Mac · {summary.failedAttachments} need
                          attention
                        </p>
                        {summary.phase === 'importing' ? (
                          <p>Import in progress or interrupted. The list contains committed messages so far.</p>
                        ) : null}
                        {summary.phase === 'cleanup-pending' ? (
                          <p>Imported messages are being deleted; they are hidden until cleanup finishes.</p>
                        ) : null}
                        {!summary.enabled && summary.phase !== 'cleanup-pending' ? (
                          <Button
                            disabled={importingSource !== null}
                            onClick={() => void reimport()}
                            data-testid="reimport-messages"
                          >
                            {importingSource === source
                              ? 'Importing…'
                              : summary.accountId
                                ? 'Reconnect Messages'
                                : 'Import Messages'}
                          </Button>
                        ) : null}
                      </>
                    );
                  case 'whatsapp':
                    return <WhatsappCoverage summary={summary} />;
                  case 'obsidian':
                    return <ObsidianCoverage summary={summary} />;
                  case 'slack':
                    return <SlackCoverage summary={summary} />;
                  case 'outlook-mail':
                    return <OutlookMailCoverage summary={summary} />;
                  case 'google-calendar':
                    return (
                      <GoogleCalendarCoverage
                        summary={summary}
                        busy={importingSource !== null}
                        onConnect={() => void reimport()}
                      />
                    );
                  case 'google-drive':
                    return <GoogleDriveCoverage summary={summary} />;
                  // Teams import coverage stays on its Settings row until Teams joins the shared import status.
                  case 'teams':
                    return null;
                  case 'apple-calendar':
                    return (
                      <AppleCalendarCoverage
                        summary={summary}
                        busy={importingSource !== null}
                        onConnect={() => void reimport()}
                      />
                    );
                  default:
                    return assertNever(source);
                }
              })()}
              {summary.lastSuccess ? (
                <p>Last completed import: {formatRecordDate(summary.lastSuccess, false)}</p>
              ) : null}
            </details>
          </section>
        ) : null}
        {importingSource ? (
          <Button
            onClick={() => {
              void brief()
                .cancelConnect(importingSource)
                .catch((e) => setError(String(e)));
            }}
          >
            Cancel import
          </Button>
        ) : null}
        {error ? (
          <p role="alert" className="error">
            {error}
            {pages.error ? (
              <>
                {' '}
                <Button onClick={pages.retry}>Retry</Button>
              </>
            ) : null}
          </p>
        ) : null}
        {list.rowsStale ? (
          <p role="status">
            Source changed. <Button onClick={() => pages.refresh()}>Refresh</Button> to update this list.
          </p>
        ) : null}
        {!list.loading && !pages.error && !rows.length ? (
          <p className="muted">
            {pages.index > 0
              ? 'The items on this page are no longer stored.'
              : 'No imported items for this source. Connect or reimport to add content.'}
          </p>
        ) : null}
        {list.ready ? (
          <ol
            ref={listRef}
            tabIndex={-1}
            aria-label={`${CONTENT_SOURCE_LABELS[source]} items`}
            className="content-browser__list"
            data-testid="content-list"
          >
            {rows.map((row) => (
              <li key={row.id} data-row-id={row.id} onClickCapture={() => list.remember(row.id)}>
                <Link
                  to={contentHref(row.id)}
                  state={{ fromContent: true, returnTo: location.pathname + location.search }}
                  className={recordRowClass({}, 'content-browser__row')}
                >
                  <RecordRowContent
                    source={row.source}
                    lead={row.title || row.label || '(No title)'}
                    excerpt={
                      row.when && row.label
                        ? `${row.label}${row.preview ? ` · ${row.preview}` : ''}`
                        : row.preview || 'No preview available'
                    }
                    label={CONTENT_SOURCE_LABELS[row.source]}
                    where={accounts.find((a) => a.accountId === row.accountId)?.label ?? null}
                    people={row.from ?? (row.label && row.label !== row.title && !row.when ? row.label : null)}
                    date={
                      row.timestamp === null
                        ? 'Date not recorded'
                        : formatListDate(row.timestamp, row.when?.allDay ?? row.source === 'obsidian', Date.now())
                    }
                  >
                    <RowBadges row={row} />
                  </RecordRowContent>
                </Link>
              </li>
            ))}
          </ol>
        ) : null}
        {list.ready ? (
          <PageControls
            index={pages.index}
            pageSize={LIST_PAGE_SIZE}
            rowCount={list.rows.length}
            total={list.total}
            hasPrevious={pages.hasPrevious}
            hasNext={pages.hasNext}
            loading={pages.loading}
            onPrevious={pages.previous}
            onNext={pages.next}
            label={`${CONTENT_SOURCE_LABELS[source]} items`}
            noun="items"
          />
        ) : null}
        <RootLink className="content-browser__back" to="/settings">
          ← Settings
        </RootLink>
        {list.loading ? <p role="status">Loading content…</p> : null}
      </div>
    </main>
  );
}

/**
 * Outlook Mail coverage (add-microsoft-outlook-mail): the window, the folders Brief holds, bodies and attachment
 * files. Accounts are added and imported on the Microsoft page in Settings, so nothing here starts a sign-in.
 */
function OutlookMailCoverage({ summary }: { summary: InspectionSummary }): JSX.Element {
  const held = summary.heldFolders ?? { count: 0, names: [] };
  const more = held.count - held.names.length;
  return (
    <>
      <p>
        {summary.lowerBound ? `Import window starts ${formatDay(summary.lowerBound)}. ` : ''}Junk Email, Deleted Items,
        Outbox and Sync Issues, and the folders inside them, are not imported.
      </p>
      <p data-testid="outlook-folders">
        {held.count
          ? `${count(held.count, 'folder held', 'folders held')}: ${held.names.join(', ')}${more > 0 ? ` and ${more} more` : ''}`
          : 'No folders held yet'}
      </p>
      <p data-testid="outlook-attachments">
        {count(summary.pendingBodies, 'body incomplete', 'bodies incomplete')} · {summary.storedAttachments ?? 0}{' '}
        attachments downloaded · {summary.pendingAttachments} pending · {summary.failedAttachments} need attention
      </p>
      {summary.phase === 'importing' ? (
        <p>Import in progress or interrupted. The list contains committed messages so far.</p>
      ) : null}
      {summary.phase === 'cleanup-pending' ? (
        <p>Imported messages are being deleted; they are hidden until cleanup finishes.</p>
      ) : null}
      {!summary.enabled && summary.phase !== 'cleanup-pending' ? (
        <p>
          Manage Outlook Mail accounts in <RootLink to="/settings/microsoft">Settings</RootLink>.
        </p>
      ) : null}
    </>
  );
}

function GoogleDriveCoverage({ summary }: { summary: InspectionSummary }): JSX.Element {
  return (
    <>
      <p>
        Brief stores file names and metadata, not file contents. Search can ask Google to match text inside accessible
        files while you type.
      </p>
      {summary.phase === 'importing' || summary.phase === 'interrupted' ? (
        <p>File listing is incomplete. The list contains committed metadata so far.</p>
      ) : null}
      {summary.phase === 'cleanup-pending' ? (
        <p>Imported metadata is being deleted; it is hidden until cleanup finishes.</p>
      ) : null}
      {!summary.enabled && summary.phase !== 'cleanup-pending' ? (
        <p>
          Manage Google Drive accounts in <RootLink to="/settings">Settings</RootLink>.
        </p>
      ) : null}
    </>
  );
}

/**
 * WhatsApp coverage (add-whatsapp-source): the window, what happens to deleted
 * messages, media downloads and older history. Linking lives in Settings only,
 * so browsing here never starts a pairing.
 */
function WhatsappCoverage({ summary }: { summary: InspectionSummary }): JSX.Element {
  const h = summary.history;
  return (
    <>
      <p>
        {summary.lowerBound ? `Import window starts ${formatDay(summary.lowerBound)}. ` : ''}A message deleted in
        WhatsApp stays listed as deleted, without its text.
      </p>
      <p data-testid="whatsapp-media">
        {summary.storedAttachments ?? 0} media downloaded · {summary.pendingAttachments} pending ·{' '}
        {summary.unavailableAttachments ?? 0} unavailable from WhatsApp · {summary.failedAttachments} need attention
      </p>
      {summary.onDemandAttachments ? (
        <p data-testid="whatsapp-on-demand">
          Choose Download on a message to get its media ({summary.onDemandAttachments} available).
        </p>
      ) : null}
      {h && h.chats > 0 ? (
        <p data-testid="whatsapp-history">
          Older history: {h.reached + h.exhausted} of {h.chats} chats complete
          {h.chats > h.reached + h.exhausted ? ` · Brief will retry incomplete chats automatically` : ''}.
        </p>
      ) : null}
      {summary.phase === 'importing' ? (
        <p>Import in progress or interrupted. The list contains committed messages so far.</p>
      ) : null}
      {summary.phase === 'cleanup-pending' ? (
        <p>Imported messages are being deleted; they are hidden until cleanup finishes.</p>
      ) : null}
    </>
  );
}

/** The text with its first letter in capitals. */
const capitalFirst = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * A Slack workspace's coverage (add-slack-source, content-inspection spec):
 * the conversations chosen, the window, those still being read back to it, a
 * pause by Slack or a lost session. A partly imported workspace never reads
 * as complete, nor as wholly read while Slack refuses a conversation (its own
 * line, `slackRefusedLine`); Sign in again lives in Settings only.
 */
export function slackCoverageState(summary: InspectionSummary, now: number): string {
  const s = summary.slack;
  if (summary.phase === 'cleanup-pending')
    return 'Imported messages are being deleted; they are hidden until cleanup finishes.';
  if (s?.sessionLost)
    return 'Slack ended Brief’s session for this workspace. Sign in again in Settings to keep importing; the messages below are kept.';
  if (s?.pausedUntil && s.pausedUntil > now)
    return `Import paused by Slack until ${formatRecordDate(s.pausedUntil, false)}. The list contains committed messages so far; it is not complete.`;
  if (!summary.enabled) return 'Disconnected. Imported messages are kept.';
  if (s && s.selected === 0)
    return 'No conversations chosen yet. Choose them in Settings; nothing is imported until then.';
  if (s && s.importing > 0)
    return `Import in progress: ${s.importing.toLocaleString()} of ${count(s.selected, 'conversation', 'conversations')} ${s.importing === 1 ? 'is' : 'are'} still being read back to the window. The list contains committed messages so far.`;
  if (summary.phase !== 'complete')
    return 'Import in progress or interrupted. The list contains committed messages so far.';
  // A conversation Slack keeps refusing no longer holds the first import open; the refusal line names it.
  return s?.refused?.count
    ? 'Every chosen conversation Slack lets Brief read has been read back to the window.'
    : 'Every chosen conversation has been read back to the window.';
}
/** `n` and its noun, singular for one ("1 conversation", "2 conversations"). */
function count(n: number, one: string, many: string): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}
/** A Slack workspace's coverage facts: what was chosen and imported, and where its files are. */
export function slackCoverageFacts(summary: InspectionSummary): { chosen: string | null; files: string } {
  const s = summary.slack;
  const pending = summary.pendingAttachments,
    onDemand = summary.onDemandAttachments ?? 0,
    failed = summary.failedAttachments;
  return {
    chosen: s
      ? `${count(s.selected, 'conversation', 'conversations')} chosen · ${count(summary.count, 'message', 'messages')} imported · import window ${BACKFILL_WINDOW_OPTIONS.find((o) => o.days === s.windowDays)?.label ?? `${s.windowDays} days`}${summary.lowerBound ? `, from ${formatDay(summary.lowerBound)}` : ''}`
      : null,
    files: `${count(summary.storedAttachments ?? 0, 'file', 'files')} downloaded · ${pending.toLocaleString()} pending · ${onDemand.toLocaleString()} available to download · ${(summary.unavailableAttachments ?? 0).toLocaleString()} unavailable from Slack · ${failed.toLocaleString()} ${failed === 1 ? 'needs' : 'need'} attention`,
  };
}
function SlackCoverage({ summary }: { summary: InspectionSummary }): JSX.Element {
  const s = summary.slack;
  const facts = slackCoverageFacts(summary);
  const refused = slackRefusedLine(s?.refused);
  return (
    <>
      <p data-testid="slack-coverage-state" role={s?.sessionLost || s?.pausedUntil ? 'status' : undefined}>
        {slackCoverageState(summary, Date.now())}
      </p>
      {facts.chosen ? <p data-testid="slack-coverage">{facts.chosen}</p> : null}
      {refused ? (
        <p data-testid="slack-refused" role="status">
          {refused}
        </p>
      ) : null}
      <p data-testid="slack-files">{facts.files}</p>
      <p>{SLACK_DELETIONS_NOTE}</p>
    </>
  );
}

/**
 * Apple Calendar coverage: the window, the account's calendars, and what is kept
 * rather than deleted. An account with only legacy rows says so and offers
 * Reimport Calendar; nothing here presents a refusal as an empty calendar.
 */
function AppleCalendarCoverage({
  summary,
  busy,
  onConnect,
}: {
  summary: InspectionSummary;
  busy: boolean;
  onConnect: () => void;
}): JSX.Element {
  const day = (ms: number | null | undefined) => (ms ? formatDay(ms) : null);
  const legacyOnly = summary.accountId === null && summary.count > 0;
  return (
    <>
      {legacyOnly ? (
        <>
          <p data-testid="apple-calendar-legacy">
            Meetings imported by an earlier version are listed here. Reimport Calendar to read them from source storage.
          </p>
          <Button disabled={busy} onClick={onConnect} data-testid="reimport-apple-calendar">
            {busy ? 'Importing…' : 'Reimport Calendar'}
          </Button>
        </>
      ) : (
        <>
          <p data-testid="apple-calendar-window">
            {summary.lowerBound
              ? `Import window: ${day(summary.lowerBound)} to ${day(summary.upperBound) ?? 'not yet complete'}. `
              : ''}
            Meetings deleted in Calendar stay here, labelled, until you delete imported data.
          </p>
          <p data-testid="apple-calendar-kept">
            {(summary.cancelledCount ?? 0).toLocaleString()} canceled occurrences kept ·{' '}
            {(summary.removedCount ?? 0).toLocaleString()} no longer on the calendar
          </p>
          {summary.calendars?.length ? (
            <ul className="content-browser__calendars" data-testid="apple-calendar-list">
              {summary.calendars.map((c) => (
                <li key={c.id}>
                  {c.name}
                  {c.state === 'unlisted'
                    ? ' · no longer in iCloud, kept and not refreshed'
                    : c.state === 'unavailable'
                      ? ' · could not be read, kept'
                      : ''}
                </li>
              ))}
            </ul>
          ) : null}
          {summary.phase === 'importing' ? (
            <p>Import in progress or interrupted. The list contains committed occurrences so far.</p>
          ) : null}
          {summary.phase === 'cleanup-pending' ? (
            <p>Imported occurrences are being deleted; they are hidden until cleanup finishes.</p>
          ) : null}
          {summary.cleanupError ? (
            // The catalog text of the stored code, never the code (make-source-imports-resilient 13.3).
            <p data-testid="apple-calendar-error">{sourceFailureText(summary.cleanupError, summary.source)}</p>
          ) : null}
          {!summary.enabled && summary.accountId && summary.phase !== 'cleanup-pending' ? (
            <Button disabled={busy} onClick={onConnect} data-testid="reconnect-apple-calendar">
              Reconnect Calendar
            </Button>
          ) : null}
        </>
      )}
    </>
  );
}

/** Google Calendar coverage: the window, the calendars and their state, cancelled occurrences kept. */
function GoogleCalendarCoverage({
  summary,
  busy,
  onConnect,
}: {
  summary: InspectionSummary;
  busy: boolean;
  onConnect: () => void;
}): JSX.Element {
  const day = (ms: number | null | undefined) => (ms ? formatDay(ms) : null);
  return (
    <>
      <p data-testid="calendar-window">
        {summary.lowerBound
          ? `Import window: ${day(summary.lowerBound)} to ${day(summary.upperBound) ?? 'not yet complete'}. `
          : ''}
        Cancelled meetings stay here, labelled, until you delete imported data.
      </p>
      <p data-testid="calendar-cancelled-count">
        {(summary.cancelledCount ?? 0).toLocaleString()} cancelled occurrences kept
      </p>
      {summary.calendars?.length ? (
        <ul className="content-browser__calendars" data-testid="calendar-list">
          {summary.calendars.map((c) => (
            <li key={c.id}>
              {c.name}
              {c.state === 'unlisted'
                ? ' · no longer listed, kept and not refreshed'
                : c.state === 'unavailable'
                  ? ' · unavailable at Google, kept'
                  : ''}
            </li>
          ))}
        </ul>
      ) : null}
      {summary.phase === 'importing' ? (
        <p>Import in progress or interrupted. The list contains committed occurrences so far.</p>
      ) : null}
      {summary.phase === 'cleanup-pending' ? (
        <p>Imported occurrences are being deleted; they are hidden until cleanup finishes.</p>
      ) : null}
      {!summary.enabled && summary.accountId && summary.phase !== 'cleanup-pending' ? (
        <Button disabled={busy} onClick={onConnect} data-testid="reconnect-google-calendar">
          Reconnect Google Calendar
        </Button>
      ) : null}
    </>
  );
}

/**
 * An Obsidian vault's coverage (add-obsidian-source): what is stored, removed,
 * excluded in Obsidian or unreadable, and the vault's access, so a blocked or
 * missing vault never reads as an empty one.
 */
const VAULT_ACCESS: Record<string, string> = {
  'permission-needed':
    'macOS is not letting Brief read this vault. Give Brief Full Disk Access, or access to the folder, in System Settings. The notes below were imported earlier.',
  unavailable:
    'The vault folder is missing or on a disk that is not connected. The notes below were imported earlier; Brief checks again on its own.',
  replaced:
    "A different folder is now at this vault's path. Reimport it in Settings. The notes below were imported earlier.",
};
function ObsidianCoverage({ summary }: { summary: InspectionSummary }): JSX.Element {
  const access = summary.vaultAccess && summary.vaultAccess !== 'connected' ? VAULT_ACCESS[summary.vaultAccess] : null;
  return (
    <>
      {access ? (
        <p role="status" data-testid="obsidian-access">
          {access}
        </p>
      ) : null}
      <p data-testid="obsidian-coverage">
        {summary.removedCount ?? 0} no longer in the vault · {summary.excludedCount ?? 0} excluded in Obsidian ·{' '}
        {summary.notDownloadedCount ?? 0} not downloaded · {summary.failedCount ?? 0} could not be read
      </p>
      {summary.invalidExclusions?.length ? (
        <p data-testid="obsidian-invalid-exclusions">
          Skipped Excluded files entries that are not valid patterns: {summary.invalidExclusions.join(', ')}
        </p>
      ) : null}
      {summary.phase === 'importing' ? (
        <p>Import in progress or interrupted. The list contains committed notes so far.</p>
      ) : null}
      {summary.phase === 'cleanup-pending' ? (
        <p>Imported notes are being deleted; they are hidden until cleanup finishes.</p>
      ) : null}
    </>
  );
}
