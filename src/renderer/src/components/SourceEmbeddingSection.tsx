/**
 * Settings → semantic search (basic-rag-search): the one local embedding model,
 * Nomic Embed Text v1.5. Eligible file indexing can acquire it automatically. Without it Search
 * stays keyword-only. Progress is embedded chunks out of indexed chunks.
 */
import { VisionModel } from './settings/FileSearch';
import { Button } from './ui/button.js';
import { brief } from '../lib/brief.js';
import { ipcErrorText } from '../lib/ipcErrorText.js';
import { useEffect, useState } from 'react';
import { EMBEDDING_MODELS, type EmbeddingSnapshot } from '../../../shared/web/embeddingModels';
import type { RagStatus } from '../../../shared/web/ragSearch';

function explain(error: string): string {
  if (error === 'qwen-retired')
    return 'Qwen3-Embedding 8B is no longer supported. Search now uses Nomic Embed Text v1.5: choose Download and use to turn semantic search back on. Keyword search keeps working meanwhile.';
  if (error === 'model-download-interrupted')
    return 'The previous model action was interrupted. Retry explicitly; no download started automatically.';
  if (/runtime-start-failed|local-model-unavailable|model-download-unavailable|active-model-unavailable/.test(error))
    return "The search model's runtime couldn't start. Retry, and keyword search keeps working meanwhile.";
  if (/local-model-missing/.test(error)) return 'This model is not downloaded. Choose Download and use to fetch it.';
  if (/disk-full/.test(error)) return 'There is not enough free disk space for this model. Free space and retry.';
  if (/identity-changed|incompatible/.test(error))
    return 'The installed model does not match the verified recipe. Retry its approved download.';
  if (/permission|http-403|http-401/.test(error))
    return 'Ollama could not access the model files. Check local file permissions and retry.';
  return error;
}

export function SourceEmbeddingSection({ setup = false }: { setup?: boolean }): JSX.Element {
  const [manage, setManage] = useState(false);
  const [statusStale, setStatusStale] = useState(false);
  const [state, setState] = useState<EmbeddingSnapshot | null>(null),
    [status, setStatus] = useState<RagStatus | null>(null),
    [error, setError] = useState('');
  const accept = (value: EmbeddingSnapshot) =>
    setState((current) => (!current || value.sequence >= current.sequence ? value : current));
  useEffect(() => {
    let live = true;
    void brief()
      .getSourceEmbeddings()
      .then((value) => {
        if (live) accept(value);
      })
      .catch(() => {
        if (live) setError('Semantic search settings unavailable');
      });
    const unsubscribe = brief().onSourceEmbeddingsChanged((value) => {
      if (live) accept(value);
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      try {
        const value = await brief().sourceSearchStatus();
        if (live) {
          setStatus(value);
          setStatusStale(false);
        }
      } catch {
        if (live) setStatusStale(true);
      } finally {
        if (live) timer = setTimeout(() => void refresh(), 2000);
      }
    };
    void refresh();
    return () => {
      live = false;
      unsubscribe();
      clearTimeout(timer);
    };
  }, []);
  const act = async (action: () => Promise<EmbeddingSnapshot>) => {
    try {
      setError('');
      accept(await action());
    } catch (e) {
      setError(ipcErrorText(e));
    }
  };
  const busy = state?.phase === 'downloading' || state?.phase === 'verifying';
  const model = EMBEDDING_MODELS['nomic-embed-text-v1.5'];
  const chunks = status?.accounts.reduce((n, a) => n + a.chunks, 0) ?? 0,
    embedded = status?.accounts.reduce((n, a) => n + a.embedded, 0) ?? 0;
  const ready = !statusStale && !!state?.enabled && status?.semantic === 'ready' && chunks > 0 && embedded === chunks;
  const show = setup || manage || busy || !!state?.error || !!error || state?.phase === 'unavailable';
  return (
    <section aria-label="Semantic search model" className={setup ? undefined : 'search-overview search-rule'}>
      {setup ? (
        <h2>Semantic search</h2>
      ) : (
        <div className="search-line">
          <h2>On this device</h2>
          <button type="button" className="search-action" aria-expanded={manage} onClick={() => setManage(!manage)}>
            Manage models {manage ? '▴' : '▾'}
          </button>
        </div>
      )}
      <div className={setup ? 'settings-model' : 'search-text-model'}>
        <div className="search-line">
          <div className="settings-model__identity">
            <strong>
              Nomic Embed Text v1.5 ·{' '}
              {state === null
                ? 'checking model status'
                : state.enabled
                  ? statusStale && state.phase === 'ready'
                    ? 'progress unavailable'
                    : ready
                      ? 'ready'
                      : state.phase
                  : 'off'}
              {state?.pending ? ' · downloading' : ''}.
            </strong>
            {show && (
              <p>
                {setup
                  ? 'About 275 MB. Runs on this device through Ollama. Keyword search works without a download.'
                  : `${model.tag} · about 275 MB · Runs locally through Ollama`}
              </p>
            )}
          </div>
          {statusStale ? <p role="status">Semantic search progress unavailable; any shown counts are stale.</p> : null}
          {state?.enabled && chunks > 0 ? (
            <p role="status" data-testid="semantic-progress">
              {embedded.toLocaleString()} of {chunks.toLocaleString()} indexed chunks embedded
            </p>
          ) : null}
        </div>
        {state?.progress ? (
          <p role="status">
            {state.progress.status}
            {state.progress.total > 0
              ? ` · ${Math.round((100 * state.progress.completed) / state.progress.total)}%`
              : ''}
          </p>
        ) : null}
        {state?.error || error ? <p role="alert">{explain(state?.error ?? error)}</p> : null}
        {show && (
          <div className="settings-model__actions">
            <Button
              type="button"
              variant="secondary"
              disabled={!state || busy}
              onClick={() => void act(() => brief().useInstalledSourceEmbedding())}
            >
              {state?.error && state.error !== 'qwen-retired' ? 'Retry using downloaded model' : 'Use downloaded model'}
            </Button>
            <Button
              type="button"
              disabled={!state || busy}
              onClick={() => void act(() => brief().downloadSourceEmbedding())}
            >
              {state?.error && state.error !== 'qwen-retired' ? 'Retry download and use' : 'Download and use'}
            </Button>
            {busy ? (
              <Button type="button" onClick={() => void act(() => brief().cancelSourceEmbedding())}>
                Cancel
              </Button>
            ) : null}
            {state?.enabled ? (
              <Button type="button" onClick={() => void act(() => brief().disableSourceEmbedding())}>
                Disable semantic search
              </Button>
            ) : null}
          </div>
        )}
      </div>
      {!setup && <VisionModel manage={manage} />}
      {!setup && manage && (
        <p className="settings-note">
          Keyword search works without a model. Ollama runs both Nomic models on this device.
        </p>
      )}
    </section>
  );
}
