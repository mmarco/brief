import type { LlmSettings, LlmSettingsPatch } from '../../../shared/web/types/settings';
import type { AskBackendId } from '../../../shared/web/askBackends';
import type { PriorityContextSettings, PriorityContextSettingsPatch } from '../../../shared/web/types/priorities';
export function editModel(
  base: LlmSettings,
  current: LlmSettings,
  vendor: AskBackendId,
  value: string | null,
): LlmSettings {
  const { ask } = current;
  return {
    ...current,
    ask: {
      ...ask,
      models: { ...ask.models, [vendor]: value },
      efforts:
        vendor === 'llmapi' && ask.models.llmapi !== value
          ? { llmapi: base.ask.models.llmapi === value ? base.ask.efforts.llmapi : null }
          : ask.efforts,
    },
  };
}
export function providerChanges(base: LlmSettings, next: LlmSettings): LlmSettingsPatch | undefined {
  const id = base.ask.backend;
  const ask: NonNullable<LlmSettingsPatch['ask']> = {};
  if (base.ask.models[id] !== next.ask.models[id]) ask.models = { [id]: next.ask.models[id] };
  if (id === 'llmapi' && base.ask.efforts.llmapi !== next.ask.efforts.llmapi) ask.efforts = next.ask.efforts;
  if (base.ask.systemPrompt !== next.ask.systemPrompt) ask.systemPrompt = next.ask.systemPrompt;
  const patch: LlmSettingsPatch = {};
  if (Object.keys(ask).length) patch.ask = ask;
  for (const key of ['priorityMatching', 'priorityMatchingConsent'] as const)
    if (base[key] !== next[key]) patch[key] = next[key];
  if (id === 'openrouter' && base.shortlistModel !== next.shortlistModel) patch.shortlistModel = next.shortlistModel;
  if (JSON.stringify(base.matchingModels[id]) !== JSON.stringify(next.matchingModels[id]))
    patch.matchingModels = { [id]: next.matchingModels[id] };
  return Object.keys(patch).length ? patch : undefined;
}
export function historyChanges(base: PriorityContextSettings | null, draft: PriorityContextSettings | null) {
  if (!base || !draft) return;
  const changes: PriorityContextSettingsPatch = {};
  for (const k of ['historyEnabled', 'includeSentReplies', 'teamsHistoryEnabled', 'teamsIncludeSentReplies'] as const)
    if (!!base[k] !== !!draft[k]) changes[k] = !!draft[k];
  return Object.keys(changes).length ? changes : undefined;
}
