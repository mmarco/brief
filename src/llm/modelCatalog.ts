import type { AskModelList, AskModelOption } from '../shared/web/askBackends.js';

export const MODEL_CATALOG_DEADLINE_MS = 5_000;
export const MODEL_CATALOG_CACHE_MS = 60 * 60 * 1000;

export interface ModelCatalogOptions {
  fetchImpl?: typeof fetch | undefined;
  deadlineMs?: number | undefined;
  now?: (() => number) | undefined;
}

/** Read a fixed public catalog without credentials. Cache only successful reads. */
export function createModelCatalog<Model extends AskModelOption>(url: string, parse: (raw: unknown) => Model[] | null) {
  let cached: { at: number; models: Model[] } | null = null;
  return {
    async read(opts: ModelCatalogOptions = {}): Promise<AskModelList<Model>> {
      const now = opts.now ?? Date.now;
      if (cached !== null && now() - cached.at < MODEL_CATALOG_CACHE_MS) return { status: 'ok', models: cached.models };
      try {
        const res = await (opts.fetchImpl ?? fetch)(url, {
          method: 'GET',
          headers: { accept: 'application/json' },
          redirect: 'error',
          signal: AbortSignal.timeout(opts.deadlineMs ?? MODEL_CATALOG_DEADLINE_MS),
        });
        if (!res.ok) return { status: 'unavailable' };
        const models = parse(await res.json());
        if (models === null) return { status: 'unavailable' };
        cached = { at: now(), models };
        return { status: 'ok', models };
      } catch {
        return { status: 'unavailable' };
      }
    },
    reset(): void {
      cached = null;
    },
  };
}
