/**
 * The models installed in the user's own Ollama, and its status (openspec simplify-ai-provider-settings, D4, D12).
 *
 *   GET  /api/version ──▶ not-running │ too-old │ …
 *   GET  /api/tags    ──▶ installed models (name, digest, modified_at)
 *   POST /api/show    ──▶ capabilities, per model, cached by name@digest
 *                          tools      → the Ask list
 *                          completion → the Matching list
 *                          embedding only → neither
 *
 * Every request goes through localOllamaRequest to the standard address only (userOllamaOrigin), never to Brief's own
 * embedding runtime on its private port, with a 2 s deadline each. A model whose `/api/show` fails is left out of both
 * lists; the others still show. The read carries no user data and changes no saved selection.
 *
 * The last catalog stays in memory (cachedOllamaCatalog), so the Ask route and matching can pick the default model on
 * every check without a request.
 */
import { localOllamaRequest, userOllamaOrigin, type OllamaTransport } from '../main/localOllama.js';
import { versionAtLeast } from '../main/localEmbedding.js';
import { newestOllamaModel, type OllamaCatalog, type OllamaModel } from '../shared/web/ollama.js';

// The choice rule lives beside the catalog type, so Settings shows the model main picks (D4).
export { newestOllamaModel };

/**
 * The oldest Ollama whose `/api/show` returns `capabilities` and whose chat streams tool calls (D12). From Ollama's
 * release notes: v0.6.4 added `capabilities` to `/api/show`, and v0.8.0 streams responses with tool calls
 * (https://github.com/ollama/ollama/releases/tag/v0.8.0). Recorded in docs/ask.md.
 */
export const OLLAMA_MIN_VERSION = '0.8.0';
/** Each call's deadline: Settings never waits long for an Ollama that does not answer. */
export const OLLAMA_CATALOG_DEADLINE_MS = 2_000;

interface Capabilities {
  tools: boolean;
  completion: boolean;
}

const capabilityCache = new Map<string, Capabilities>();
let lastCatalog: OllamaCatalog | null = null;
let reading: Promise<OllamaCatalog> | null = null;
const defaultsListeners = new Set<() => void>();

/**
 * Called after a read that changed the state or the newest model of either list: the routes that use the Ollama
 * defaults (Ask, matching, row summaries) check again. Returns the unsubscribe.
 */
export function onOllamaDefaultsChange(listener: () => void): () => void {
  defaultsListeners.add(listener);
  return () => defaultsListeners.delete(listener);
}

const defaultsKey = (catalog: OllamaCatalog | null): string =>
  catalog === null
    ? ''
    : JSON.stringify([catalog.state, newestOllamaModel(catalog.ask), newestOllamaModel(catalog.matching)]);

/** The last catalog read in this process, or null before the first read. No request. */
export function cachedOllamaCatalog(): OllamaCatalog | null {
  return lastCatalog;
}

/** Tests only: forget the last catalog and every cached capability. */
export function resetOllamaCatalogCache(): void {
  capabilityCache.clear();
  lastCatalog = null;
  reading = null;
  defaultsListeners.clear();
}

/**
 * The catalog. Without `refresh`, the last catalog answers when there is one; with it, or before the first read, the
 * status and the lists are read again. Reads that overlap share one request set.
 */
export async function readOllamaCatalog(
  opts: { refresh?: boolean | undefined; transport?: OllamaTransport | undefined } = {},
): Promise<OllamaCatalog> {
  if (!opts.refresh && lastCatalog !== null) return lastCatalog;
  if (reading !== null) return reading;
  const run = readFresh(opts.transport ?? fetch).then((catalog) => {
    const changed = defaultsKey(lastCatalog) !== defaultsKey(catalog);
    lastCatalog = catalog;
    if (changed) for (const listener of defaultsListeners) listener();
    return catalog;
  });
  reading = run;
  try {
    return await run;
  } finally {
    if (reading === run) reading = null;
  }
}

const notRunning = (): OllamaCatalog => ({ state: 'not-running', version: null, installed: 0, ask: [], matching: [] });

async function readFresh(transport: OllamaTransport): Promise<OllamaCatalog> {
  const version = await readVersion(transport);
  if (version === null) return notRunning();
  if (!supported(version)) return { state: 'too-old', version, installed: 0, ask: [], matching: [] };
  const tags = await readTags(transport);
  if (tags === null) return notRunning();
  const described = await Promise.all(
    tags.map(async (tag) => {
      const caps = await readCapabilities(transport, tag.name, tag.digest);
      return caps === null ? null : { ...tag, ...caps };
    }),
  );
  const models = described.filter((m): m is OllamaModel => m !== null).sort((a, b) => a.name.localeCompare(b.name));
  const ask = models.filter((m) => m.tools);
  const matching = models.filter((m) => m.completion);
  return { state: ask.length === 0 ? 'no-model' : 'running', version, installed: tags.length, ask, matching };
}

/** `0.13.0-rc1` compares as `0.13.0`. */
function supported(version: string): boolean {
  return versionAtLeast(version.replace(/[-+].*$/, ''), OLLAMA_MIN_VERSION);
}

async function call(
  transport: OllamaTransport,
  path: string,
  init: RequestInit,
): Promise<Record<string, unknown> | null> {
  try {
    const answer = await localOllamaRequest(path, init, {
      transport,
      deadlineMs: OLLAMA_CATALOG_DEADLINE_MS,
      origin: userOllamaOrigin(),
      fail: (code) => new Error(code),
    });
    return answer.ok ? answer.payload : null;
  } catch {
    return null;
  }
}

async function readVersion(transport: OllamaTransport): Promise<string | null> {
  const payload = await call(transport, '/api/version', { method: 'GET' });
  return typeof payload?.version === 'string' && payload.version !== '' ? payload.version : null;
}

async function readTags(
  transport: OllamaTransport,
): Promise<Array<Pick<OllamaModel, 'name' | 'digest' | 'modifiedAt'>> | null> {
  const payload = await call(transport, '/api/tags', { method: 'GET' });
  if (payload === null || !Array.isArray(payload.models)) return null;
  const out: Array<Pick<OllamaModel, 'name' | 'digest' | 'modifiedAt'>> = [];
  for (const raw of payload.models as unknown[]) {
    if (typeof raw !== 'object' || raw === null) continue;
    const entry = raw as Record<string, unknown>;
    const name = typeof entry.name === 'string' ? entry.name : typeof entry.model === 'string' ? entry.model : '';
    if (name === '') continue;
    out.push({
      name,
      digest: typeof entry.digest === 'string' ? entry.digest : '',
      modifiedAt: typeof entry.modified_at === 'string' ? entry.modified_at : '',
    });
  }
  return out;
}

/** A model's declared capabilities, or null when `/api/show` fails (that model is then left out; nothing is cached). */
async function readCapabilities(
  transport: OllamaTransport,
  name: string,
  digest: string,
): Promise<Capabilities | null> {
  const key = `${name}@${digest}`;
  const cached = capabilityCache.get(key);
  if (cached !== undefined) return cached;
  const payload = await call(transport, '/api/show', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: name }),
  });
  if (payload === null || !Array.isArray(payload.capabilities)) return null;
  const declared = new Set((payload.capabilities as unknown[]).filter((c): c is string => typeof c === 'string'));
  const caps = { tools: declared.has('tools'), completion: declared.has('completion') };
  capabilityCache.set(key, caps);
  return caps;
}
