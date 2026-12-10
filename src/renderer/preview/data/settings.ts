/** Settings and Ask configuration: the shipped defaults, with Claude's key present. */
import type { PreviewHandlers } from '../bridge.js';
import { DEFAULT_LLM_SETTINGS, DEFAULT_PREFERENCES } from '../../../shared/web/types/settings.js';

export const settingsHandlers: PreviewHandlers = {
  getPreferences: () => ({
    ...DEFAULT_PREFERENCES,
    permissions: {
      full_disk_access: 'granted',
      automation: 'unprompted',
    },
  }),
  listConnectorStatus: () => [
    { id: 'gmail', status: 'connected' },
    { id: 'slack', status: 'connected' },
    { id: 'imessage', status: 'connected' },
    { id: 'google-calendar', status: 'connected' },
    { id: 'apple-calendar', status: 'connected' },
    { id: 'apple-notes', status: 'connected' },
    { id: 'obsidian', status: 'connected' },
  ],
  getAppBundlePath: () => '/Applications/Brief.app',
  getLlmSettings: () => DEFAULT_LLM_SETTINGS,
  getPriorityContextSettings: () => ({ historyEnabled: false, includeSentReplies: false, modeRevision: 0 }),
  getAskBackendReadiness: () => ({
    anthropic: true,
    llmapi: false,
    openrouter: false,
    openai: false,
    keyStatus: { anthropic: 'saved', llmapi: 'missing', openrouter: 'missing', openai: 'missing' },
  }),
  // The preview has no network: model lists read as unavailable, so Settings shows the saved or default model.
  getDecisionModels: () => ({ status: 'unavailable' }),
  getOpenAiModels: () => ({ status: 'unavailable' }),
};
