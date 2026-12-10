/**
 * Priority matching on OpenAI (unify-ai-provider D4): the decision client of the OpenAI provider.
 *
 *   POST https://api.openai.com/v1/decisions   Authorization: Bearer <key>
 *   { model, input: <message text>, questions: [{ type: "predicate", name: <question id>, instructions }] }
 *
 * The answers are a list: `{ type: "predicate", name, probability }`, or `{ type: "refusal", name }`, which stores
 * nothing for that id.
 */
import { assertQuestionCount, isProbability, isRecord, postDecision, readInputTokens } from './http.js';
import { conversationGateInstructions, decisionInstructions, type DecisionClient } from './types.js';

export const OPENAI_DECISIONS_URL = 'https://api.openai.com/v1/decisions';

export const openAiDecide: DecisionClient = async (opts, request, signal) => {
  const ids = assertQuestionCount('openAiDecide', request);
  const questions = Object.entries(request.questions).map(([id, text]) => ({
    type: 'predicate',
    name: id,
    instructions:
      request.instructionMode === 'conversation-gate'
        ? conversationGateInstructions(text)
        : decisionInstructions(text, request.grounded),
  }));
  const posted = await postDecision(
    {
      url: OPENAI_DECISIONS_URL,
      apiKey: opts.apiKey,
      fetchImpl: opts.fetchImpl,
      body: { model: opts.model, input: request.state, questions },
    },
    signal,
  );
  if (!posted.ok) return posted;
  const answers = readPredicateAnswers(posted.body, ids);
  if (Object.keys(answers).length === 0) return { ok: false, reason: 'unreadable' };
  return { ok: true, answers, inputTokens: readInputTokens(posted.body) };
};

/** A probability in 0 to 1 for each asked name; a refusal and any other answer are left out. */
function readPredicateAnswers(body: unknown, ids: readonly string[]): Record<string, number> {
  if (!isRecord(body) || !Array.isArray(body['answers'])) return {};
  const asked = new Set(ids);
  const usable = new Map<string, number>();
  for (const answer of body['answers'] as unknown[]) {
    if (!isRecord(answer) || answer['type'] !== 'predicate') continue;
    const name = answer['name'];
    const p = answer['probability'];
    if (typeof name !== 'string' || !asked.has(name) || usable.has(name) || !isProbability(p)) continue;
    usable.set(name, p);
  }
  // fromEntries defines own keys, so an id such as `__proto__` stays data.
  return Object.fromEntries(usable);
}
