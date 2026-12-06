/**
 * The gate priority matching asks before each request (unify-ai-provider D6). Main keeps one per provider that has
 * decision models, and the Ask answers on that provider hold it.
 *
 *   llmapi      the llmapi.ai limiter (llmapiLimiter.ts): the account's 30 requests a minute shared with Ask,
 *               the Ask-in-progress hold and the provider wait
 *   openrouter  createProviderGate: no published request limit, so no window; the Ask-in-progress hold and the
 *   openai      provider wait (429 with Retry-After, 60 s when absent) only
 *
 * Matching sends one request at a time on every provider. A gate sends nothing and never sleeps.
 */
import type { LlmapiLimiter } from './llmapiLimiter';

export type MatchingGate = Pick<LlmapiLimiter, 'tryStartMatch' | 'providerWait'>;

/** A gate that an Ask answer can hold. */
export type AskHeldGate = MatchingGate & Pick<LlmapiLimiter, 'askStarted'>;

/** The wait matching gets while an Ask answer is in progress: the end of an answer is not known ahead. */
const ASK_IN_PROGRESS_WAIT_MS = 1000;

export function createProviderGate(clock: { now(): number }): AskHeldGate {
  let openAnswers = 0;
  let providerWaitUntil = 0;
  return {
    askStarted() {
      openAnswers++;
      let open = true;
      return () => {
        if (!open) return;
        open = false;
        openAnswers--;
      };
    },
    tryStartMatch() {
      const now = clock.now();
      let waitMs = 0;
      if (openAnswers > 0) waitMs = ASK_IN_PROGRESS_WAIT_MS;
      if (providerWaitUntil > now) waitMs = Math.max(waitMs, providerWaitUntil - now);
      return waitMs > 0 ? { ok: false, waitMs: Math.max(1, Math.ceil(waitMs)) } : { ok: true };
    },
    providerWait(ms) {
      if (!(ms > 0)) return;
      providerWaitUntil = Math.max(providerWaitUntil, clock.now() + ms);
    },
  };
}
