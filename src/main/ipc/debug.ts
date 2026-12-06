/**
 * Debug requests: index statistics, rebuilding the search index, and the
 * search preview (lexical, semantic and hybrid
 * requests and per-account index status over the same retrieval worker
 * production Search and Ask use. Rebuild is development-only here (Settings
 * has its own); main owns that gate, renderer visibility is not a check.
 */
import type { DomainHandlers } from './registry';
import { validateRagRequest, type RagRequest, type RagResult, type RagStatus } from '../../shared/web/ragSearch';
import { getStats, type Db } from '../../db/index';
interface RetrievalApi {
  query(request: RagRequest, signal?: AbortSignal): Promise<RagResult>;
  status(): Promise<RagStatus>;
  rebuild(): Promise<RagStatus>;
}
/** The requests this module answers, derived from its handler object (no hand-kept list). */
export type DebugRequest = keyof ReturnType<typeof createDebugIpc>;
export function createDebugIpc(
  db: () => Db | null | undefined,
  client: () => RetrievalApi | undefined,
  isDev: boolean,
) {
  const current = () => {
    const value = client();
    if (!value) throw Error('retrieval-unavailable');
    return value;
  };
  const queries = new Map<string, AbortController>();
  const keyFor = (event: unknown, key: unknown): string | null =>
    typeof key === 'string' && /^[a-zA-Z0-9-]{1,128}$/.test(key)
      ? `${(event as { sender?: { id?: number } } | null)?.sender?.id ?? 0}:${key}`
      : null;
  return {
    getStats: () => {
      const value = db();
      if (!value) throw new Error('DB not open');
      return getStats(value);
    },
    rebuildSearchIndex: async () => {
      if (!db() || !client()) throw new Error('retrieval-unavailable');
      const status = await current().rebuild();
      return { rows: status.accounts.reduce((sum, row) => sum + row.documents, 0) };
    },
    sourceSearchPreviewEnabled: () => isDev,
    // A read-only local query, like brief:search: available in every build (as before basic-rag-search).
    sourceSearch: async (event, request, key) => {
      validateRagRequest(request);
      const id = keyFor(event, key);
      if (!id) return current().query(request);
      // A newer request from the same window and key supersedes the older one.
      const controller = new AbortController();
      queries.get(id)?.abort();
      queries.set(id, controller);
      try {
        return await current().query(request, controller.signal);
      } finally {
        if (queries.get(id) === controller) queries.delete(id);
      }
    },
    cancelSourceSearch: (event, key) => {
      const id = keyFor(event, key);
      if (id) queries.get(id)?.abort();
    },
    sourceSearchStatus: async () => current().status(),
    sourceSearchRebuild: async () => {
      if (!isDev) throw Error('retrieval-unavailable');
      return current().rebuild();
    },
  } satisfies DomainHandlers;
}
