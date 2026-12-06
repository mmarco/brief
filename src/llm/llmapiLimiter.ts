/**
 * One request limiter for llmapi.ai in main (openspec add-inbox-priorities D3).
 *
 * llmapi.ai allows 30 requests a minute for the account, so Ask on the LLM API
 * backend and priority matching share one count: the start times of all
 * recorded requests in a rolling 60 s window.
 *
 *   Ask       recordAsk() per request    always recorded, never held
 *             askStarted() per answer    holds matching until it ends
 *   matching  tryStartMatch()            ok while no answer is open, no
 *                                        provider wait is active and fewer
 *                                        than 24 requests are in the window
 *   429       providerWait(ms)           holds matching, never Ask
 *
 * It sends nothing and never sleeps: a caller asks and acts on the answer.
 */

export const LLMAPI_REQUESTS_PER_MINUTE = 30;
/** Matching starts only below this count, so 6 requests a minute stay free for Ask. */
export const LLMAPI_MATCH_CEILING = 24;
const WINDOW_MS = 60_000;
/** The wait matching gets while an Ask answer is in progress: the end of an answer is not known ahead. */
const ASK_IN_PROGRESS_WAIT_MS = 1000;

export interface LlmapiLimiter {
  /** Records one Ask request start. It always succeeds, also above the limit. */
  recordAsk(): void;
  /** Marks one Ask answer as in progress; the returned function ends it (a second call does nothing). */
  askStarted(): () => void;
  /** Records one matching request start when one may start now; otherwise records nothing and says how long to wait. */
  tryStartMatch(): { ok: true } | { ok: false; waitMs: number };
  /** The provider said to wait (a 429 with Retry-After): matching is held for `ms` from now. */
  providerWait(ms: number): void;
}

export function createLlmapiLimiter(clock: { now(): number }): LlmapiLimiter {
  /** Request start times inside the window, oldest first. */
  let starts: number[] = [];
  let openAnswers = 0;
  let providerWaitUntil = 0;

  const prune = (now: number): void => {
    if (starts.length > 0 && starts[0]! <= now - WINDOW_MS) starts = starts.filter((at) => at > now - WINDOW_MS);
  };
  const record = (now: number): void => {
    prune(now);
    starts.push(now);
    // A clock that steps back keeps the list ordered, so the oldest stays first.
    if (starts.length > 1 && starts[starts.length - 2]! > now) starts.sort((a, b) => a - b);
  };

  return {
    recordAsk() {
      record(clock.now());
    },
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
      prune(now);
      let waitMs = 0;
      if (openAnswers > 0) waitMs = Math.max(waitMs, ASK_IN_PROGRESS_WAIT_MS);
      if (providerWaitUntil > now) waitMs = Math.max(waitMs, providerWaitUntil - now);
      if (starts.length >= LLMAPI_MATCH_CEILING) {
        // A start fits once the count is one below the ceiling: when this start leaves the window.
        const freeing = starts[starts.length - LLMAPI_MATCH_CEILING]!;
        waitMs = Math.max(waitMs, freeing + WINDOW_MS - now);
      }
      if (waitMs > 0) return { ok: false, waitMs: Math.max(1, Math.ceil(waitMs)) };
      record(now);
      return { ok: true };
    },
    providerWait(ms) {
      if (!(ms > 0)) return;
      providerWaitUntil = Math.max(providerWaitUntil, clock.now() + ms);
    },
  };
}
