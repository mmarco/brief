/**
 * The one HTTP step every decision client shares (unify-ai-provider D4): a POST to a fixed origin with the Bearer key
 * and no redirect, read into a typed result. An error body is never read, and no provider text leaves this function.
 *
 *   network error         unavailable (an abort is rethrown)
 *   401, 403              key-refused
 *   429                   rate-limited, with Retry-After in ms when given
 *   another 4xx           unreadable: the request was refused as malformed, and a retry cannot succeed
 *   5xx                   unavailable
 *   2xx, not JSON         unreadable
 */
import { isAbortError, parseRetryAfter } from '../providers/types.js';
import { MAX_DECISION_QUESTIONS, type DecisionFailure, type DecisionRequest } from './types.js';

export function assertQuestionCount(client: string, request: DecisionRequest): string[] {
  const ids = Object.keys(request.questions);
  if (ids.length > MAX_DECISION_QUESTIONS) {
    throw new Error(`${client} takes at most ${MAX_DECISION_QUESTIONS} questions, got ${ids.length}`);
  }
  return ids;
}

export async function postDecision(
  opts: { url: string; apiKey: string; fetchImpl?: typeof fetch | undefined; body: unknown },
  signal: AbortSignal,
): Promise<{ ok: true; body: unknown } | DecisionFailure> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const unavailableUnlessAborted = (err: unknown): DecisionFailure => {
    if (isAbortError(err) || signal.aborted) throw err;
    return { ok: false, reason: 'unavailable' };
  };

  let res: Response;
  try {
    res = await fetchImpl(opts.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.apiKey}` },
      body: JSON.stringify(opts.body),
      signal,
      redirect: 'error',
    });
  } catch (err) {
    return unavailableUnlessAborted(err);
  }

  if (!res.ok) {
    // The error body is not read: no reason needs its text.
    void res.body?.cancel().catch(() => undefined);
    if (res.status === 401 || res.status === 403) return { ok: false, reason: 'key-refused' };
    if (res.status === 429) {
      const retryAfterMs = parseRetryAfter(res.headers.get('retry-after'), Date.now());
      return retryAfterMs === null
        ? { ok: false, reason: 'rate-limited' }
        : { ok: false, reason: 'rate-limited', retryAfterMs };
    }
    if (res.status >= 400 && res.status < 500) return { ok: false, reason: 'unreadable' };
    return { ok: false, reason: 'unavailable' };
  }

  let raw: string;
  try {
    raw = await res.text();
  } catch (err) {
    return unavailableUnlessAborted(err);
  }
  try {
    return { ok: true, body: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const isProbability = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;

/** The input tokens a provider reports (`usage.input_tokens`, or `usage.prompt_tokens`), else 0. */
export function readInputTokens(body: unknown): number {
  if (!isRecord(body) || !isRecord(body['usage'])) return 0;
  const usage = body['usage'];
  const tokens = usage['input_tokens'] ?? usage['prompt_tokens'];
  return typeof tokens === 'number' && Number.isFinite(tokens) && tokens >= 0 ? tokens : 0;
}

/**
 * The answers of a `noul` envelope (llmapi.ai and OpenRouter): `answers[id].noul` for each asked id. A refusal, a
 * probability outside 0 to 1 and an id that was not asked are left out.
 */
export function readNoulAnswers(body: unknown, ids: readonly string[]): Record<string, number> {
  if (!isRecord(body) || !isRecord(body['answers'])) return {};
  const given = body['answers'];
  const usable: [string, number][] = [];
  for (const id of ids) {
    if (!Object.hasOwn(given, id)) continue;
    const answer = given[id];
    if (!isRecord(answer) || answer['type'] === 'refusal') continue;
    const p = answer['noul'];
    if (isProbability(p)) usable.push([id, p]);
  }
  // fromEntries defines own keys, so an id such as `__proto__` stays data.
  return Object.fromEntries(usable);
}
