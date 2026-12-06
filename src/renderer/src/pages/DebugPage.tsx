import { brief } from '../lib/brief.js';
import { Button } from '../components/ui/button';
import { SourceSearchPreview } from '../components/SourceSearchPreview.js';
/**
 * /__debug — local diagnostics and derived source-index rebuild.
 */

import { useCallback, useEffect, useState } from 'react';
import { RootLink as Link } from '../components/NavigationLink.js';
import type { IndexStats as Stats } from '../../../shared/web/types.js';
import type { RagStatus } from '../../../shared/web/ragSearch.js';
import '../styles/debug.css';

interface RebuildOutcome {
  ok: boolean;
  rows: number;
  error?: string | undefined;
}

function LocalSearchDiagnostics(): JSX.Element {
  const [status, setStatus] = useState<RagStatus | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    void brief()
      .sourceSearchStatus()
      .then(
        (result) => {
          if (live) setStatus(result);
        },
        () => {
          if (live) setFailed(true);
        },
      );
    return () => {
      live = false;
    };
  }, []);
  const pending = failed ? 'Unavailable' : 'Checking…';
  return (
    <section aria-label="Local search">
      <h4>Local search</h4>
      <dl className="settings-diagnostic-facts">
        <div>
          <dt>Keyword index</dt>
          <dd>{status ? (status.indexing ? 'Indexing' : 'Ready') : pending}</dd>
        </div>
        <div>
          <dt>Semantic model</dt>
          <dd>{status ? { ready: 'Ready', disabled: 'Off', unavailable: 'Unavailable' }[status.semantic] : pending}</dd>
        </div>
        <div>
          <dt>Model</dt>
          <dd>Nomic Embed Text v1.5</dd>
        </div>
      </dl>
    </section>
  );
}

export function DebugPage({ embedded = false }: { embedded?: boolean } = {}): JSX.Element {
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rebuilding, setRebuilding] = useState(false);
  const [lastRebuild, setLastRebuild] = useState<RebuildOutcome | null>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await brief().getStats();
      setStats(next);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const rebuild = useCallback(async () => {
    setRebuilding(true);
    try {
      const { rows } = await brief().rebuildSearchIndex();
      setLastRebuild({ ok: true, rows });
    } catch (err) {
      setLastRebuild({ ok: false, rows: 0, error: (err as Error).message });
    } finally {
      setRebuilding(false);
    }
  }, []);

  const busy = rebuilding;
  const Container = embedded ? 'section' : 'main';

  return (
    <Container className="debug-page">
      <header className="debug-page__head">
        {embedded && <h3>Diagnostics</h3>}
        <Link to={embedded ? '/settings/search-and-assistant?tab=search' : '/'} className="debug-page__back">
          {embedded ? '← Search' : '← Brief'}
        </Link>
        {!embedded && (
          <>
            <h1 className="page__title">Index debug</h1>
            <p className="debug-page__dek">Local search status and stored record counts.</p>
          </>
        )}
      </header>
      {embedded && <LocalSearchDiagnostics />}
      <SourceSearchPreview />

      {error && (
        <div className="debug-page__error">
          <strong>Error:</strong> <code>{error}</code>
        </div>
      )}

      <section className="debug-page__section">
        <h2 className="debug-page__section-head">Index state</h2>
        <table className="debug-page__table">
          <tbody>
            {stats === null ? (
              <tr>
                <td>Loading…</td>
              </tr>
            ) : (
              [
                ['contacts', stats.contacts],
                ['contact_identities', stats.contactIdentities],
                ['source records (live)', stats.sourceRecords],
                ['calendar occurrences', stats.calendarOccurrences],
              ].map(([name, value]) => (
                <tr key={String(name)}>
                  <td className="debug-page__name">{name}</td>
                  <td className="debug-page__value">{value}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </section>

      <section className="debug-page__section">
        <h2 className="debug-page__section-head">Search index</h2>
        <p className="debug-page__dek">
          Rebuilds derived SQLite keyword documents from source records. Imported source data, accounts, checkpoints and
          saved chats stay in place.
        </p>
        <Button variant="secondary" onClick={() => void rebuild()} disabled={busy}>
          {rebuilding ? 'Rebuilding…' : 'Rebuild search index'}
        </Button>
        {lastRebuild && (
          <p className={lastRebuild.ok ? 'debug-page__dek' : 'debug-page__failure'}>
            {lastRebuild.ok ? `Indexed ${lastRebuild.rows} documents` : `Failed: ${lastRebuild.error}`}
          </p>
        )}
      </section>
    </Container>
  );
}
