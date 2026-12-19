import type { AskBackendId } from '../../shared/web/askBackends';
import { DEFAULT_FILE_ALLOWANCE, type FilePolicy } from '../../shared/web/fileIndex';
import { DEFAULT_LLMAPI_MODEL } from '../../shared/web/types/settings';

export interface Selection {
  backend: AskBackendId;
  model: string;
}
export function suggestedModel(selection: Selection) {
  switch (selection.backend) {
    case 'anthropic':
      return 'claude-haiku-4-5';
    case 'openai':
      return 'gpt-4o-mini';
    case 'openrouter':
      return 'deepseek/deepseek-v4.1-flash';
    case 'llmapi':
      return selection.model || DEFAULT_LLMAPI_MODEL;
    case 'ollama':
      return selection.model;
  }
}
function includeDirectFiles(policy: FilePolicy): FilePolicy {
  return policy.excluded.includes('added')
    ? { ...policy, excluded: policy.excluded.filter((source) => source !== 'added') }
    : policy;
}
export function policyForVendor(saved: FilePolicy | undefined, selection: Selection): FilePolicy {
  const previous = saved && includeDirectFiles(saved);
  const vendor = selection.backend;
  if (!previous)
    return { excluded: [], paused: false, vendor, model: suggestedModel(selection), allowance: DEFAULT_FILE_ALLOWANCE };
  if (!previous.vendor || previous.vendor === vendor) {
    if (previous.vendor === 'ollama' && !previous.model && selection.model)
      return { ...previous, model: selection.model };
    return previous;
  }
  const models = { ...previous.models, [previous.vendor]: previous.model };
  return { ...previous, vendor, models, model: models[vendor] ?? suggestedModel(selection) };
}
export function rememberSelection(previous: FilePolicy, next: FilePolicy): FilePolicy {
  const models = { ...previous.models };
  if (previous.vendor) models[previous.vendor] = previous.model;
  if (next.vendor) models[next.vendor] = next.model;
  return includeDirectFiles({
    ...previous,
    ...next,
    models,
    allowance: !next.vendor || next.vendor === 'ollama' ? previous.allowance : next.allowance,
  });
}
