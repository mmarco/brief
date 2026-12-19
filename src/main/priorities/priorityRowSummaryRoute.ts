/**
 * The row summary route of the saved vendor (simplify-ai-provider-settings D11): the vendor's Ask model, on every vendor
 * whose wire is the OpenAI chat format. Claude has none: it would need an Anthropic summary adapter. A cloud vendor needs
 * its own Settings-saved key, as matching does; Ollama needs none, because nothing leaves the Mac.
 *
 * The cache fingerprint is the Ask route, so a Matching model change keeps cached summaries.
 */
import type { GroupSuggestionRouteResult } from '../../ask/groupSuggestions';
import type { LlmRoute } from '../../llm/askRoute';
import type { MatchingGate } from '../../llm/matchingGate';
import {
  isLocalVendor,
  type AskBackendId,
  type AskKeyStatus,
  type KeyedAskBackendId,
} from '../../shared/web/askBackends';
import type { SummaryRoute } from './priorityRowSummaryCoordinator';

/** The vendors with row summaries. */
export const ROW_SUMMARY_VENDORS = ['openrouter', 'openai', 'llmapi', 'ollama'] as const;
export type RowSummaryVendor = (typeof ROW_SUMMARY_VENDORS)[number];

function isRowSummaryVendor(backend: AskBackendId): backend is RowSummaryVendor {
  return (ROW_SUMMARY_VENDORS as readonly string[]).includes(backend);
}

export function priorityRowSummaryRoute(deps: {
  backend: AskBackendId;
  /** The Settings key status of one cloud vendor; an environment-only key does not count. */
  keyStatus(backend: KeyedAskBackendId): AskKeyStatus;
  /** The vendor's Ask route with its own key (resolveGroupSuggestionRoute). */
  resolve(): GroupSuggestionRouteResult;
  /** The vendor's gate, shared with Ask and matching. */
  gate(backend: RowSummaryVendor): MatchingGate;
  generate(route: LlmRoute, bodies: string[], signal: AbortSignal): ReturnType<SummaryRoute['generate']>;
}): SummaryRoute | null {
  if (!isLocalVendor(deps.backend) && deps.keyStatus(deps.backend) !== 'saved') return null;
  const result = deps.resolve();
  if (!result.ready) return null;
  const route = result.route;
  const backend = route.backend;
  if (!isRowSummaryVendor(backend)) return null;
  return {
    fingerprint: JSON.stringify([backend, route.modelId]),
    gate: deps.gate(backend),
    generate: (bodies, signal) => deps.generate(route, bodies, signal),
  };
}
