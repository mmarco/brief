/**
 * OpenRouter's decision models for Settings' decision model dropdown (unify-ai-provider D7). Runs in main, without
 * credentials, like the Ask list (openRouterModels.ts).
 *
 *   GET https://openrouter.ai/api/v1/models?output_modalities=decisions   (public: no key, no user data)
 *     └─ keep an entry whose `endpoints` list `/api/alpha/decisions`, the route the decision client calls
 *
 * The reply is untrusted JSON: every field is narrowed where it is read. A successful list is cached for an hour.
 */
import { decisionContextWindow } from './decisions/types.js';
import type { AskModelList, AskModelOption } from '../shared/web/askBackends.js';
import { createModelCatalog, type ModelCatalogOptions } from './modelCatalog.js';
import { OPENROUTER_BASE_URL } from './providers/openrouter.js';

export const OPENROUTER_DECISION_MODELS_URL = `${OPENROUTER_BASE_URL}/models?output_modalities=decisions`;
const DECISIONS_ENDPOINT = '/api/alpha/decisions';

export function createOpenRouterDecisionModelCatalog(): (opts?: ModelCatalogOptions) => Promise<AskModelList> {
  const catalog = createModelCatalog(OPENROUTER_DECISION_MODELS_URL, parseOpenRouterDecisionModels);
  return (opts) => catalog.read(opts);
}

export const readOpenRouterDecisionModels = createOpenRouterDecisionModelCatalog();

export function parseOpenRouterDecisionModels(raw: unknown): AskModelOption[] | null {
  const data = isRecord(raw) ? raw['data'] : undefined;
  if (!Array.isArray(data)) return null;
  const models = new Map<string, AskModelOption>();
  for (const entry of data) {
    if (models.size >= 2_000) break;
    if (!isRecord(entry)) continue;
    const id = entry['id'];
    if (typeof id !== 'string' || id.length > 256 || !/^[^/\s]+\/[^/\s]+$/.test(id) || models.has(id)) continue;
    const endpoints = entry['endpoints'];
    if (!Array.isArray(endpoints) || !endpoints.includes(DECISIONS_ENDPOINT)) continue;
    const name = typeof entry['name'] === 'string' ? entry['name'].trim() : '';
    models.set(id, {
      ...decisionContextWindow(entry['context_length']),
      id,
      name: (name || id).slice(0, 128),
      family: id.slice(0, id.indexOf('/')),
      deprecated: false,
    });
  }
  return [...models.values()];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
