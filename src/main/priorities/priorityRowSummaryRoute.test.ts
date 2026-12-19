/**
 * The row summary route follows the saved vendor's Ask model (simplify-ai-provider-settings D11, task 2.5): every
 * vendor that uses the OpenAI chat format has one, Claude has none, and a cloud vendor needs its own saved key.
 */
import { describe, expect, it, vi } from 'vitest';
import type { GroupSuggestionRouteResult } from '../../ask/groupSuggestions';
import { createProviderGate } from '../../llm/matchingGate';
import type { AskBackendId, AskKeyStatus } from '../../shared/web/askBackends';
import { priorityRowSummaryRoute } from './priorityRowSummaryRoute';

function routeFor(backend: AskBackendId, keyStatus: AskKeyStatus = 'saved') {
  const gate = createProviderGate({ now: () => 0 });
  const generate = vi.fn(async () => new Map());
  const resolve = vi.fn((): GroupSuggestionRouteResult => ({
    ready: true,
    route: { backend, tier: 1, modelId: `${backend}-ask-model`, downgradeReason: null, reasoningEffort: null },
    fingerprint: 'unused',
  }));
  const route = priorityRowSummaryRoute({
    backend,
    keyStatus: () => keyStatus,
    resolve,
    gate: () => gate,
    generate,
  });
  return { route, gate, generate, resolve };
}

describe('priorityRowSummaryRoute', () => {
  it.each<AskBackendId>(['openrouter', 'openai', 'llmapi', 'ollama'])(
    'summary route per vendor: %s uses the Ask model',
    async (backend) => {
      const { route, gate, generate } = routeFor(backend);
      expect(route).not.toBeNull();
      expect(route!.fingerprint).toBe(JSON.stringify([backend, `${backend}-ask-model`]));
      expect(route!.gate).toBe(gate);
      const signal = new AbortController().signal;
      await route!.generate(['body'], signal);
      expect(generate).toHaveBeenCalledWith(
        expect.objectContaining({ backend, modelId: `${backend}-ask-model` }),
        ['body'],
        signal,
      );
    },
  );

  it('summary route per vendor: anthropic has none', () => {
    expect(routeFor('anthropic').route).toBeNull();
  });

  it('a cloud vendor needs its own saved key; ollama needs none', () => {
    const openai = routeFor('openai', 'environment');
    expect(openai.route).toBeNull();
    expect(openai.resolve).not.toHaveBeenCalled();
    expect(routeFor('ollama', 'missing').route).not.toBeNull();
  });

  it('a route that is not ready gives none', () => {
    const route = priorityRowSummaryRoute({
      backend: 'openrouter',
      keyStatus: () => 'saved',
      resolve: () => ({ ready: false, reason: 'missing-key', backend: 'openrouter', fingerprint: 'unused' }),
      gate: () => createProviderGate({ now: () => 0 }),
      generate: vi.fn(),
    });
    expect(route).toBeNull();
  });
});
