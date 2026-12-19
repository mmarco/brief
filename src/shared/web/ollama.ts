/**
 * The user's own Ollama as Settings and Ask see it (openspec simplify-ai-provider-settings, D4, D12). Main reads it
 * (src/llm/ollamaModels.ts); the window gets this shape through `getOllamaCatalog`.
 */

/** Running; nothing answers; answers with a version Brief does not support; or answers with no model Ask can use. */
export type OllamaState = 'running' | 'not-running' | 'too-old' | 'no-model';

/** One installed model and what it declares in `/api/show` `capabilities`. */
export interface OllamaModel {
  name: string;
  digest: string;
  /** `modified_at` from `/api/tags`: the choice rule picks the most recent one. */
  modifiedAt: string;
  tools: boolean;
  completion: boolean;
}

export interface OllamaCatalog {
  state: OllamaState;
  /** `/api/version`, or null when nothing answers. */
  version: string | null;
  /** Every installed model, embedding-only models included ("Running · N models installed"). */
  installed: number;
  /** Models that can use tools: the Ask model list. */
  ask: OllamaModel[];
  /** Models that can return structured answers (`completion`): the Matching model list. */
  matching: OllamaModel[];
}

/** Ask's answer when nothing answers at the standard address (D10): the answer fails with Retry. */
export const OLLAMA_NOT_RUNNING = 'Ollama is not running on this Mac';
/** The answer when no model is saved and no installed model can use tools (the route's OLLAMA_NO_MODEL). */
export const OLLAMA_NO_MODEL_TEXT =
  'No installed Ollama model can answer Ask. Install a model that can use tools, then choose it in Settings › AI provider.';
/** The refusal when the catalog found an Ollama older than the minimum version: nothing is sent to it. */
export const OLLAMA_TOO_OLD_TEXT =
  'Ollama needs an update. Get the latest Ollama, then check again in Settings › AI provider.';

/**
 * What the Ask question box says, beside its Settings link, while Ollama is selected and cannot answer (D10). The same
 * copy as main's refusals, so the box and a failed answer agree.
 */
export const OLLAMA_ASK_BLOCKED_TEXT: Record<Exclude<OllamaState, 'running'>, string> = {
  'not-running': `${OLLAMA_NOT_RUNNING}. Open Ollama, or choose another provider in Settings › AI provider.`,
  'no-model': OLLAMA_NO_MODEL_TEXT,
  'too-old': OLLAMA_TOO_OLD_TEXT,
};

/** The most recently modified model in a list, or null when the list is empty (the choice rule, D4). */
export function newestOllamaModel(list: readonly OllamaModel[]): string | null {
  let newest: OllamaModel | null = null;
  let newestAt = -Infinity;
  for (const model of list) {
    const at = Date.parse(model.modifiedAt);
    const time = Number.isNaN(at) ? -Infinity : at;
    if (newest === null || time > newestAt) {
      newest = model;
      newestAt = time;
    }
  }
  return newest?.name ?? null;
}
