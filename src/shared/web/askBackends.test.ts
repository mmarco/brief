import { describe, expect, it } from 'vitest';
import {
  ASK_BACKEND_IDS,
  ASK_BACKEND_LABELS,
  KEYED_ASK_BACKEND_IDS,
  isLocalVendor,
  resolveAskBackendId,
} from './askBackends.js';

describe('AI vendors (simplify-ai-provider-settings)', () => {
  it('vendor order and labels', () => {
    expect(ASK_BACKEND_IDS).toEqual(['openrouter', 'anthropic', 'openai', 'ollama', 'llmapi']);
    expect(KEYED_ASK_BACKEND_IDS).toEqual(['openrouter', 'anthropic', 'openai', 'llmapi']);
    expect(ASK_BACKEND_LABELS).toEqual({
      openrouter: 'OpenRouter',
      anthropic: 'Claude',
      openai: 'OpenAI',
      ollama: 'Ollama · this Mac',
      llmapi: 'LLM API',
    });
    expect(isLocalVendor('ollama')).toBe(true);
    for (const id of KEYED_ASK_BACKEND_IDS) expect(isLocalVendor(id)).toBe(false);
  });

  it('unknown or missing vendor resolves to openrouter', () => {
    expect(resolveAskBackendId('codex')).toBe('openrouter');
    expect(resolveAskBackendId(undefined)).toBe('openrouter');
    // Preferences map the retired Bonsai id to Ollama (v24); this resolver does not.
    expect(resolveAskBackendId('llamacpp')).toBe('openrouter');
    for (const id of ASK_BACKEND_IDS) expect(resolveAskBackendId(id)).toBe(id);
  });
});
