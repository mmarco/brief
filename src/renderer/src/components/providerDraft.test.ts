import { it, expect } from 'vitest';
import { DEFAULT_LLM_SETTINGS as initial } from '../../../shared/web/types/settings';
import { editModel, providerChanges } from './providerDraft';
it('submits only changed settings and goes clean after a complete revert', () => {
  const next = { ...initial, priorityMatching: !initial.priorityMatching };
  expect(providerChanges(initial, next)).toEqual({ priorityMatching: next.priorityMatching });
  expect(providerChanges(initial, initial)).toBeUndefined();
});
it('restores saved effort after undoing a model change', () => {
  const base = {
    ...initial,
    ask: { ...initial.ask, backend: 'llmapi' as const, efforts: { llmapi: 'high' as const } },
  };
  const changed = editModel(base, base, 'llmapi', 'new');
  expect(changed.ask.efforts.llmapi).toBeNull();
  expect(providerChanges(base, editModel(base, changed, 'llmapi', null))).toBeUndefined();
});
