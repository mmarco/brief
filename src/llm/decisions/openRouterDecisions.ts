/**
 * Priority matching on OpenRouter (unify-ai-provider D4): the decision client of the OpenRouter provider.
 *
 *   POST https://openrouter.ai/api/alpha/decisions   Authorization: Bearer <key>
 *
 * The envelope is llmapi.ai's: one message as `state` and one `noul` question per priority, keyed by the caller's
 * question id, with the same criteria. An answer is `answers[id].noul`, or `{ type: "refusal" }`, which stores nothing
 * for that id. The API is marked alpha: a changed shape reads as unreadable, and the matcher pauses.
 */
import { assertQuestionCount, postDecision, readInputTokens, readNoulAnswers } from './http.js';
import {
  CONVERSATION_GATE_CRITERIA,
  conversationGateInstructions,
  DECISION_CRITERIA,
  decisionInstructions,
  type DecisionClient,
} from './types.js';

export const OPENROUTER_DECISIONS_URL = 'https://openrouter.ai/api/alpha/decisions';

export const openRouterDecide: DecisionClient = async (opts, request, signal) => {
  const ids = assertQuestionCount('openRouterDecide', request);
  const questions = Object.fromEntries(
    Object.entries(request.questions).map(([id, text]) => [
      id,
      {
        type: 'noul',
        instructions:
          request.instructionMode === 'conversation-gate'
            ? conversationGateInstructions(text)
            : decisionInstructions(text, request.grounded),
        criteria: request.instructionMode === 'conversation-gate' ? CONVERSATION_GATE_CRITERIA : DECISION_CRITERIA,
      },
    ]),
  );
  const posted = await postDecision(
    {
      url: OPENROUTER_DECISIONS_URL,
      apiKey: opts.apiKey,
      fetchImpl: opts.fetchImpl,
      body: { model: opts.model, state: request.state, questions },
    },
    signal,
  );
  if (!posted.ok) return posted;
  const answers = readNoulAnswers(posted.body, ids);
  if (Object.keys(answers).length === 0) return { ok: false, reason: 'unreadable' };
  return { ok: true, answers, inputTokens: readInputTokens(posted.body) };
};
