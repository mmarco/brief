/**
 * The decide port of priority matching (unify-ai-provider D4): one request holds one message and one yes/no question
 * per priority, and one client per decision API sends it.
 *
 *   llmapi      llmapiDecide          src/llm/providers/llmapi.ts
 *   openrouter  openRouterDecide      src/llm/decisions/openRouterDecisions.ts
 *   openai      openAiDecide          src/llm/decisions/openAiDecisions.ts
 *
 * A provider problem never throws: it becomes a typed reason. Only a caller error (more than 20 questions) and an abort
 * throw. No result holds provider text, so a key that a provider body can echo never leaves a client.
 */

export interface DecisionRequest {
  /** The message text. */
  state: string;
  /** Question id to priority text. */
  questions: Record<string, string>;
}

export type DecisionFailureReason = 'key-refused' | 'rate-limited' | 'unavailable' | 'unreadable';

export type DecisionFailure = { ok: false; reason: DecisionFailureReason; retryAfterMs?: number };

/**
 * The answers by question id, each a probability in 0 to 1. An id the provider refused or did not answer is missing,
 * and the matcher asks it again in a later run.
 */
export type DecisionResult = { ok: true; answers: Record<string, number>; inputTokens: number } | DecisionFailure;

export interface DecisionClientOptions {
  apiKey: string;
  /** The decision model: the saved one, or the provider's default. */
  model: string;
  fetchImpl?: typeof fetch | undefined;
}

export type DecisionClient = (
  opts: DecisionClientOptions,
  request: DecisionRequest,
  signal: AbortSignal,
) => Promise<DecisionResult>;

/** The questions one request can hold, and so the priority limit (add-inbox-priorities D1). */
export const MAX_DECISION_QUESTIONS = 20;

/** The yes/no question for one priority. The priority text goes between quotes, as data; JSON encoding escapes it. */
export function decisionInstructions(priority: string): string {
  return `Does acting on this inbox message move this priority of the reader forward: "${priority}"`;
}

/** The `noul` criteria. llmapi.ai refuses a `noul` question without them; OpenRouter takes the same. */
export const DECISION_CRITERIA = {
  true: 'The message asks for, decides or reports something that directly advances this priority.',
  false: 'The message is unrelated to this priority, or it only shares a word or a topic with it.',
} as const;
