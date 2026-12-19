/**
 * Reads the user's Ollama again later while it cannot serve matching (simplify-ai-provider-settings D4).
 *
 * With no saved Matching model, matching on Ollama uses the newest model in the last catalog read. When that read found
 * Ollama not running, too old, or without a model that can return structured answers, matching is `unavailable` and
 * starts no pass, so nothing else would read the catalog again. While Ollama is the vendor and the last read is not
 * usable, this reads it again on the matcher's own backoff (5 s, doubling up to 5 min). A read that changes the state
 * or the newest model calls the catalog's listeners (onOllamaDefaultsChange), and main's listener makes matching check
 * its route again. It stops when the vendor changes, the matching switch goes off, a read finds a usable Ollama, or
 * Brief quits (main's priorities stop).
 *
 *   check() ──▶ Ollama selected and last read not usable? ──▶ one timer ──▶ read ──▶ check()
 */
import { cachedOllamaCatalog } from '../llm/ollamaModels';
import type { OllamaCatalog } from '../shared/web/ollama';
import type { LlmSettings } from '../shared/web/types/settings';
import { PRIORITY_RETRY_FIRST_MS, PRIORITY_RETRY_MAX_MS } from './priorities/priorityMatcher';

/** Main's `active()`: Ollama is the saved vendor and the matching switch is on. */
export function ollamaRetryActive(settings: Pick<LlmSettings, 'ask' | 'priorityMatching'>): boolean {
  return settings.ask.backend === 'ollama' && settings.priorityMatching;
}

export interface OllamaCatalogRetryDeps {
  /** Ollama is the saved vendor and matching is switched on (ollamaRetryActive). */
  active(): boolean;
  /** A fresh catalog read (readOllamaCatalog with refresh). */
  read(): Promise<OllamaCatalog>;
  clock: { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(handle: unknown): void };
}

export interface OllamaCatalogRetry {
  /** Arms one timer when Ollama is selected and the last read is not usable; otherwise resets the wait. Idempotent. */
  check(): void;
  /** Quit: cancels the timer; later checks do nothing. */
  stop(): void;
}

const usable = (catalog: OllamaCatalog | null): boolean =>
  catalog !== null && catalog.state === 'running' && catalog.matching.length > 0;

export function createOllamaCatalogRetry(deps: OllamaCatalogRetryDeps): OllamaCatalogRetry {
  let timer: unknown = null;
  let reading = false;
  let stopped = false;
  let delayMs = PRIORITY_RETRY_FIRST_MS;

  function check(): void {
    if (stopped || timer !== null || reading) return;
    if (!deps.active() || usable(cachedOllamaCatalog())) {
      delayMs = PRIORITY_RETRY_FIRST_MS;
      return;
    }
    const wait = delayMs;
    delayMs = Math.min(delayMs * 2, PRIORITY_RETRY_MAX_MS);
    timer = deps.clock.setTimeout(() => {
      timer = null;
      if (stopped) return;
      if (!deps.active()) {
        delayMs = PRIORITY_RETRY_FIRST_MS;
        return;
      }
      reading = true;
      void deps
        .read()
        .catch(() => undefined)
        .finally(() => {
          reading = false;
          check();
        });
    }, wait);
  }

  return {
    check,
    stop() {
      stopped = true;
      if (timer !== null) deps.clock.clearTimeout(timer);
      timer = null;
    },
  };
}
