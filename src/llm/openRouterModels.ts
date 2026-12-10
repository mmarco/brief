import {
  OPENROUTER_CEREBRAS_PROVIDER,
  OPENROUTER_CEREBRAS_SUFFIX,
  type AskModelList,
  type AskModelOption,
} from '../shared/web/askBackends.js';
import { createModelCatalog, type ModelCatalogOptions } from './modelCatalog.js';
import { OPENROUTER_BASE_URL } from './providers/openrouter.js';

export const OPENROUTER_MODELS_URL = `${OPENROUTER_BASE_URL}/models?supported_parameters=tools&output_modalities=text&input_modalities=text`;
export const OPENROUTER_STRUCTURED_MODELS_URL = `${OPENROUTER_BASE_URL}/models?supported_parameters=structured_outputs&output_modalities=text&input_modalities=text`;

/** Matching uses JSON Schema output, not Ask's tool-calling capability. Keep the catalogs independent. */
export function createOpenRouterStructuredModelCatalog(): (opts?: ModelCatalogOptions) => Promise<AskModelList> {
  const catalog = createModelCatalog(OPENROUTER_STRUCTURED_MODELS_URL, parseOpenRouterStructuredModels);
  return (opts) => catalog.read(opts);
}

export const readOpenRouterStructuredModels = createOpenRouterStructuredModelCatalog();

export function createOpenRouterModelCatalog(): (opts?: ModelCatalogOptions) => Promise<AskModelList> {
  const automatic = createModelCatalog(OPENROUTER_MODELS_URL, parseOpenRouterModels);
  const cerebras = createModelCatalog(
    `${OPENROUTER_MODELS_URL}&providers=${OPENROUTER_CEREBRAS_PROVIDER}`,
    parseOpenRouterModels,
  );

  return async (opts) => {
    const [allModels, cerebrasModels] = await Promise.all([automatic.read(opts), cerebras.read(opts)]);
    if (allModels.status !== 'ok' || cerebrasModels.status !== 'ok') return allModels;

    const pinned = cerebrasModels.models
      .map((model) => ({ ...model, id: `${model.id}${OPENROUTER_CEREBRAS_SUFFIX}`, family: 'Cerebras' }))
      .filter((model) => model.id.length <= 256);
    return { status: 'ok', models: [...allModels.models, ...pinned] };
  };
}

export const readOpenRouterModels = createOpenRouterModelCatalog();

export function parseOpenRouterModels(raw: unknown): AskModelOption[] | null {
  return parseOpenRouterByParameter(raw, 'tools');
}

export function parseOpenRouterStructuredModels(raw: unknown): AskModelOption[] | null {
  return parseOpenRouterByParameter(raw, 'structured_outputs');
}

function parseOpenRouterByParameter(raw: unknown, parameter: 'tools' | 'structured_outputs'): AskModelOption[] | null {
  const data = isRecord(raw) ? raw['data'] : undefined;
  if (!Array.isArray(data)) return null;
  const models = new Map<string, AskModelOption>();
  for (const entry of data) {
    if (models.size >= 2_000) break;
    if (!isRecord(entry)) continue;
    const id = entry['id'];
    if (typeof id !== 'string' || id.length > 256 || !/^[^/\s]+\/[^/\s]+$/.test(id) || models.has(id)) continue;
    const architecture = entry['architecture'];
    if (!isRecord(architecture)) continue;
    const inputs = architecture['input_modalities'];
    const outputs = architecture['output_modalities'];
    const parameters = entry['supported_parameters'];
    if (!Array.isArray(inputs) || !inputs.includes('text')) continue;
    if (!Array.isArray(outputs) || outputs.length !== 1 || outputs[0] !== 'text') continue;
    if (!Array.isArray(parameters) || !parameters.includes(parameter)) continue;
    const name = typeof entry['name'] === 'string' ? entry['name'].trim() : '';
    models.set(id, { id, name: (name || id).slice(0, 128), family: id.slice(0, id.indexOf('/')), deprecated: false });
  }
  return [...models.values()];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
