import { useEffect, useState } from 'react';
import { DEFAULT_FILE_ALLOWANCE, type FileIndexStatus, type FileSourceKind } from '../../../../shared/web/fileIndex';
import { providerName, useFileSettings } from './FileAnalysis';
import { brief } from '../../lib/brief';
import { Button } from '../ui/button';
import './FileSearch.css';

const labels: Record<FileSourceKind, string> = {
  gmail: 'Gmail',
  'apple-mail': 'iCloud Mail',
  'outlook-mail': 'Outlook Mail',
  imessage: 'Messages',
  whatsapp: 'WhatsApp',
  slack: 'Slack',
  added: 'Added to Brief',
};

export function FileSearch() {
  const { status, refresh, failed } = useFileSettings();
  useEffect(() => {
    void brief()
      .fileIndexAction('preview')
      .then(refresh)
      .catch(() => void refresh());
    const timer = setInterval(() => void refresh(), 3000);
    return () => clearInterval(timer);
  }, [refresh]);
  return status ? (
    <FileSearchForm stale={failed} key={status.vendor} status={status} onRefresh={refresh} />
  ) : (
    <p className="settings-note">{failed ? 'File search settings are unavailable.' : 'Checking file search…'}</p>
  );
}

const date = (stamp: number) =>
  new Date(stamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
function Coverage({ status }: { status: FileIndexStatus }) {
  const rows = status.coverage ?? [];
  const total = rows.reduce((n, r) => n + r.files, 0);
  const completed = rows.reduce((n, r) => n + r.complete, 0);
  const dates = rows.flatMap((r) => (r.oldest === null ? [] : [r.oldest]));
  if (!total)
    return <p className="settings-note">{status.files ? 'Checking coverage…' : 'No eligible files found yet.'}</p>;
  return (
    <div className="coverage-summary">
      <div className="search-line">
        <strong>
          {completed.toLocaleString()} of {total.toLocaleString()} files indexed
        </strong>
        <span className="settings-note">{(total - completed).toLocaleString()} remaining</span>
      </div>
      <progress value={completed} max={total} aria-label="Files fully indexed" />
      <div className="coverage-bottom">
        <span className="settings-note">
          {dates.length ? 'Oldest indexed file · ' + date(Math.min(...dates)) : 'No files complete yet'}
        </span>
        <details>
          <summary>Coverage by source</summary>
          <div className="search-inset">
            {rows.map((r) => (
              <div className="source-coverage" key={r.source}>
                <div className="search-line">
                  <strong>{labels[r.source]}</strong>
                  <span>
                    {r.complete} of {r.files} indexed
                  </span>
                </div>
                <p>
                  {r.local} local{r.oldestLocal === null ? '' : ' · Oldest ' + date(r.oldestLocal)}
                  {status.policy?.vendor && (
                    <>
                      {' '}
                      · {r.provider} with provider
                      {r.oldestProvider === null ? '' : ' · Oldest ' + date(r.oldestProvider)}
                    </>
                  )}
                </p>
                <p>
                  {r.oldest === null ? 'None complete' : 'Oldest indexed · ' + date(r.oldest)}
                  {r.files > r.complete ? ' · ' + (r.files - r.complete) + ' incomplete' : ''}
                  {r.newestGap === null ? '' : ' · Newest gap ' + date(r.newestGap)}
                </p>
              </div>
            ))}
          </div>
        </details>
      </div>
    </div>
  );
}
export function FileSearchForm({
  status,
  onRefresh,
  stale = false,
}: {
  status: FileIndexStatus;
  onRefresh: () => Promise<void>;
  stale?: boolean;
}) {
  const { policy, used } = status;
  const allowance = policy ? policy.allowance : DEFAULT_FILE_ALLOWANCE;
  const [draft, setDraft] = useState<{ count: string; unlimited: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const enabled = !!policy && !policy.paused;
  const limit = draft?.unlimited ? null : Number(draft?.count);
  const invalid = limit !== null && (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000000);
  const now = new Date();
  const reset = new Date(now.getFullYear(), now.getMonth() + 1, 1).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
  async function run(action: () => Promise<void>, saved = false) {
    setBusy(true);
    setError('');
    try {
      await action();
      if (saved) setDraft(null);
      await onRefresh();
    } catch {
      setError('Could not update indexing. Try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="file-search search-overview" aria-label="Image and PDF search">
      <div className="search-line">
        <h2>Images and PDFs</h2>
        <Button
          size="compact"
          variant="secondary"
          disabled={busy || stale}
          onClick={() => void run(() => brief().fileIndexAction(enabled ? 'pause' : 'resume'))}
        >
          {enabled ? 'Pause indexing' : 'Resume indexing'}
        </Button>
      </div>
      {stale && <p role="alert">Coverage unavailable. Showing the last known counts.</p>}
      {!enabled && <p role="status">Indexing paused. Existing matches remain available.</p>}
      <Coverage status={status} />
      {status.failed > 0 && (
        <div className="search-line">
          <p>{status.failed} files need attention. Retrying may incur charges.</p>
          <Button
            size="compact"
            disabled={busy || !enabled || stale}
            onClick={() => void run(() => brief().fileIndexAction('retry'))}
          >
            Retry unfinished files
          </Button>
        </div>
      )}
      <div className="search-line search-rule">
        <div>
          <strong>
            {allowance === null
              ? 'Unlimited requests'
              : Math.max(0, allowance - used).toLocaleString() + ' requests left'}
          </strong>
          <p className="settings-note">
            {used.toLocaleString()}
            {allowance === null ? '' : ' of ' + allowance.toLocaleString()} used this month across all providers. Resets{' '}
            {reset}.
          </p>
        </div>
        {!draft && (
          <Button
            size="compact"
            variant="secondary"
            disabled={stale || busy}
            onClick={() =>
              setDraft({ count: String(allowance ?? DEFAULT_FILE_ALLOWANCE), unlimited: allowance === null })
            }
          >
            Edit limit
          </Button>
        )}
      </div>
      {allowance !== null && used >= allowance && (
        <p role="status">Monthly limit reached. Local indexing can continue.</p>
      )}
      {draft && (
        <form
          className="search-inset"
          onSubmit={(e) => {
            e.preventDefault();
            if (!invalid && limit !== allowance && !busy && !stale)
              void run(() => brief().configureFileIndex({ change: 'search', allowance: limit }), true);
          }}
        >
          <div className="search-line">
            <label>
              Monthly requests
              <input
                type="number"
                min="1"
                max="1000000"
                value={draft.count}
                disabled={draft.unlimited || busy}
                onChange={(e) => setDraft({ ...draft, count: e.target.value })}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={draft.unlimited}
                disabled={busy}
                onChange={(e) => setDraft({ ...draft, unlimited: e.target.checked })}
              />
              Unlimited
            </label>
            <div className="settings-model__actions">
              <Button type="button" size="compact" disabled={busy} onClick={() => setDraft(null)}>
                Cancel
              </Button>
              <Button size="compact" type="submit" disabled={busy || stale || invalid || limit === allowance}>
                Save limit
              </Button>
            </div>
          </div>
          {invalid && <p role="alert">Enter a whole number between 1 and 1,000,000.</p>}
          <p>Each image, page or retry can cost one paid request. This limit does not cap spending.</p>
        </form>
      )}
      <div className="search-line">
        <div>
          <strong>{!policy?.vendor ? 'Local only' : providerName(status.vendor)}</strong>
          <p className="settings-note">
            {!policy?.vendor || policy.vendor === 'ollama'
              ? 'Image and PDF processing stays on this device.'
              : !status.available
                ? 'Missing provider key. Local processing is available.'
                : 'Analyzes eligible images and PDF pages. Charges may apply.'}
          </p>
        </div>
        <a href="#/settings/search-and-assistant?tab=ai-provider">AI provider →</a>
      </div>
      {error && <p role="alert">{error}</p>}
      {status.message && <p role="status">{status.message}</p>}
    </section>
  );
}
export function VisionModel({ manage }: { manage: boolean }) {
  const { status, refresh, failed } = useFileSettings();
  const [error, setError] = useState(false);
  if (!status) return <p>{failed ? 'Vision status unavailable.' : 'Checking Vision…'}</p>;
  const label = failed
    ? 'Status unavailable'
    : status.downloading
      ? 'Downloading…'
      : !status.vision
        ? 'Not installed'
        : !status.semantic
          ? 'Semantic search off'
          : 'Installed';
  return (
    <div className="search-line">
      <div>
        <strong>Nomic Embed Vision v1.5</strong>
        {manage && <p className="settings-note">Visual similarity for images and PDF pages · 375 MB on this device</p>}
        {error && <p role="alert">Could not update Vision. Try again.</p>}
      </div>
      <span className="settings-note">{label}</span>
      {!status.vision && (manage || status.downloading || !!status.message || error) && (
        <Button
          size="compact"
          disabled={failed}
          onClick={() => {
            setError(false);
            void brief()
              .fileIndexAction(status.downloading ? 'cancel' : 'download')
              .then(refresh)
              .catch(() => setError(true));
          }}
        >
          {status.downloading ? 'Cancel download' : 'Download Vision'}
        </Button>
      )}
    </div>
  );
}
