import type { KnowledgeListRequest, KnowledgePage } from '../../shared/web/knowledge';
import type { SourceStatusFacts, WhatsappHistory } from '../../shared/web/sourceStatusMetadata';
import type { SourceSyncSnapshot } from '../../shared/web/sourceSyncStatus';
import { UtilityClient, type ForkFn } from './utility-client';
import type { RetrievalReply, RetrievalRequest } from './retrieval-protocol';
import type { RagRequest, RagResult, RagSourceCounts, RagStatus } from '../../shared/web/ragSearch';
export class RetrievalClient {
  private readonly client: UtilityClient<RetrievalReply>;
  private closed = false;
  private metadataFlights = new Map<string, Promise<unknown>>();
  /** Main's current embedding runtime origin, handed to every worker this client forks (D4). */
  private embeddingOrigin: string | null = null;
  private metadata<T>(type: 'source-facts' | 'sync-status' | 'whatsapp-history' | 'status'): Promise<T> {
    if (this.closed) return Promise.reject(Error('retrieval-closed'));
    let flight = this.metadataFlights.get(type);
    if (!flight) {
      flight = this.client.request<T>((id) => ({ id, type }) satisfies RetrievalRequest).result;
      this.metadataFlights.set(type, flight);
      const current = flight;
      void flight
        .finally(() => {
          if (this.metadataFlights.get(type) === current) this.metadataFlights.delete(type);
        })
        .catch(() => {});
    }
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('source-status-timeout')), 5000);
      void flight!.then(
        (value) => {
          clearTimeout(timer);
          resolve(value as T);
        },
        (error) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }
  sourceFacts(): Promise<SourceStatusFacts> {
    return this.metadata('source-facts');
  }
  syncStatus(): Promise<SourceSyncSnapshot[]> {
    return this.metadata('sync-status');
  }
  whatsappHistory(): Promise<WhatsappHistory> {
    return this.metadata('whatsapp-history');
  }
  constructor(workerPath: string, dbPath: string, fork?: ForkFn) {
    this.client = new UtilityClient({
      workerPath,
      fork,
      serviceName: 'Brief retrieval',
      label: 'retrieval',
      env: () =>
        ({
          ...process.env,
          BRIEF_RETRIEVAL_DB: dbPath,
          ...(this.embeddingOrigin ? { BRIEF_EMBEDDING_ORIGIN: this.embeddingOrigin } : {}),
        }) as Record<string, string>,
      route: (msg) =>
        msg.type === 'result' ? { id: msg.id, value: msg.value } : { id: msg.id, error: new Error(msg.code) },
    });
  }
  private call<T>(build: (id: number) => RetrievalRequest, signal?: AbortSignal, deadlineMs = 75_000): Promise<T> {
    if (this.closed) return Promise.reject(Error('retrieval-closed'));
    const { id, result } = this.client.request<T>(build);
    const cancel = () => {
      this.client.post({ id: 0, type: 'cancel', requestId: id } satisfies RetrievalRequest);
      this.client.cancel(id, new Error('retrieval-cancelled'));
    };
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    // A deadline kills the shared worker: settle every request it owns before
    // the next call can refork, not just this foreground query.
    const timer = setTimeout(() => {
      void this.client.terminateAndSettle(new Error('retrieval-timeout'));
    }, deadlineMs);
    return result.finally(() => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    });
  }
  /** Points the worker's embeddings at main's current runtime: posted to a live worker, in the env of the next one. */
  setEmbeddingOrigin(origin: string | null): void {
    this.embeddingOrigin = origin;
    this.client.post({ id: 0, type: 'embedding-origin', origin } satisfies RetrievalRequest);
  }
  queryKnowledge(generation: string, request: KnowledgeListRequest): Promise<KnowledgePage> {
    return this.call((id) => ({ id, type: 'knowledge-query', generation, request }));
  }
  query(request: RagRequest, signal?: AbortSignal): Promise<RagResult> {
    return this.call((id) => ({ id, type: 'query', request }), signal);
  }
  /** Keyword-match counts per source kind for global Search's tabs (add-search-source-filters). */
  counts(query: string, signal?: AbortSignal, contactId?: string): Promise<RagSourceCounts> {
    return this.call((id) => ({ id, type: 'counts', query, ...(contactId ? { contactId } : {}) }), signal);
  }
  status(): Promise<RagStatus> {
    return this.metadata('status');
  }
  rebuild(): Promise<RagStatus> {
    return this.call((id) => ({ id, type: 'rebuild' }));
  }
  async stop(): Promise<void> {
    this.closed = true;
    await this.client.dispose();
  }
}
