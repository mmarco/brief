import { Button, InlineAction } from './ui/button';
/**
 * Development search preview (Debug page, basic-rag-search): the same engine
 * as Search and Ask, with the mode forced to lexical, semantic or hybrid, each
 * hit's matched-by value and fused score, per-account index counts and
 * Rebuild. Main refuses these requests outside development builds.
 */
import { brief } from '../lib/brief.js';
import { useEffect, useState, useRef } from 'react';
import { DrilldownLink as Link } from './NavigationLink.js';
import { useNavigationNavigate } from '../lib/navigationHistoryContext.js';
import type { RagHit, RagMode, RagStatus, RagWarning } from '../../../shared/web/ragSearch';
import { RAG_K_MAX } from '../../../shared/web/ragSearch';
import { keywordOnlyCopy } from '../lib/searchWarningCopy';
import { contactOfSlackCard, isSlackCard, sourceRecordHref } from '../lib/openContent';
export function SourceSearchPreview(): JSX.Element | null {
  const [enabled, setEnabled] = useState(false),
    [query, setQuery] = useState(''),
    [mode, setMode] = useState<RagMode>('hybrid');
  const [status, setStatus] = useState<RagStatus | null>(null),
    [hits, setHits] = useState<RagHit[]>([]),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [warning, setWarning] = useState<RagWarning | null>(null);
  const sequence = useRef(0),
    currentKey = useRef<string | null>(null);
  const navigate = useNavigationNavigate('drilldown');
  const cancelPrevious = () => {
    if (currentKey.current) void brief().cancelSourceSearch(currentKey.current);
    currentKey.current = null;
  };
  const reset = () => {
    cancelPrevious();
    sequence.current++;
    setBusy(false);
    setHits([]);
    setWarning(null);
  };
  useEffect(() => () => cancelPrevious(), []);
  useEffect(() => {
    let live = true;
    void brief()
      .sourceSearchPreviewEnabled()
      .then((on) => {
        if (live) setEnabled(on);
      });
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const refresh = () => {
      void brief()
        .sourceSearchStatus()
        .then((s) => {
          if (live) setStatus(s);
        })
        .catch(() => {
          if (live) setError('Search unavailable');
        });
    };
    refresh();
    const timer = setInterval(refresh, 1500);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [enabled]);
  if (!enabled) return null;
  const search = async () => {
    cancelPrevious();
    const n = ++sequence.current,
      key = `preview-${crypto.randomUUID()}`;
    currentKey.current = key;
    setBusy(true);
    setError('');
    try {
      const result = await brief().sourceSearch({ query, mode, k: RAG_K_MAX }, key);
      if (n === sequence.current) {
        setHits(result.hits);
        setWarning(result.warning ?? null);
      }
    } catch {
      if (n === sequence.current) setError('Search unavailable');
    } finally {
      if (n === sequence.current) {
        currentKey.current = null;
        setBusy(false);
      }
    }
  };
  const rebuild = async () => {
    setBusy(true);
    setError('');
    try {
      setStatus(await brief().sourceSearchRebuild());
      setHits([]);
    } catch {
      setError('Search unavailable');
    } finally {
      setBusy(false);
    }
  };
  // A Slack profile card has no Content detail: it opens its Contact, as Search lists it (D117).
  const openSlackCard = async (recordId: string) => {
    try {
      const href = await contactOfSlackCard(recordId);
      if (href) navigate(href);
      else setError('No Contact holds this Slack profile yet.');
    } catch {
      setError('Search unavailable');
    }
  };
  const route = (h: RagHit) => sourceRecordHref(h.source, h.recordId, h.accountId);
  return (
    <section aria-label="Search preview" className="debug-page__section debug-preview">
      <h2 className="debug-page__section-head">Search preview</h2>
      <p>Development preview of the search engine (sqlite-rag-mcp port) that Search and Ask use.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <label>
          Query{' '}
          <input
            value={query}
            onChange={(e) => {
              reset();
              setQuery(e.target.value);
            }}
            maxLength={512}
          />
        </label>
        <label>
          Mode{' '}
          <select
            aria-label="Retrieval mode"
            value={mode}
            onChange={(e) => {
              reset();
              setMode(e.target.value as RagMode);
            }}
          >
            <option value="lexical">Lexical</option>
            <option value="semantic">Semantic</option>
            <option value="hybrid">Hybrid</option>
          </select>
        </label>
        <Button type="submit" disabled={busy}>
          Search
        </Button>
      </form>
      <Button variant="secondary" disabled={busy} onClick={() => void rebuild()}>
        Rebuild index
      </Button>
      {error ? <p role="alert">{error}</p> : null}
      {warning ? <p role="status">{keywordOnlyCopy(warning)}</p> : null}
      {status ? (
        <p>
          Semantic: {status.semantic}
          {status.indexing ? ' · indexing' : ''}
        </p>
      ) : null}
      <ul aria-label="Index counts">
        {status?.accounts.map((a) => (
          <li key={a.accountId}>
            {a.source}: {a.documents} records · {a.chunks} chunks · {a.embedded} embedded
          </li>
        ))}
      </ul>
      <ul>
        {hits.map((h) => (
          <li key={h.recordId}>
            {isSlackCard(h) ? (
              <InlineAction type="button" onClick={() => void openSlackCard(h.recordId)}>
                {h.title || 'Untitled'}
              </InlineAction>
            ) : (
              <Link to={route(h)}>{h.title || 'Untitled'}</Link>
            )}{' '}
            · {h.source} · {h.bodyStatus}
            <p>{h.snippet}</p>
            <small>
              Matched by {h.matchedBy} · score {h.score.toFixed(4)}
            </small>
          </li>
        ))}
      </ul>
      {!busy && query && hits.length === 0 ? (
        <p>{status?.indexing ? 'No matches yet; indexing is incomplete.' : 'No matches.'}</p>
      ) : null}
    </section>
  );
}
