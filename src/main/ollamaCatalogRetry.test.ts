import { afterEach, describe, expect, it } from 'vitest';
import {
  cachedOllamaCatalog,
  onOllamaDefaultsChange,
  readOllamaCatalog,
  resetOllamaCatalogCache,
} from '../llm/ollamaModels';
import { PRIORITY_RETRY_FIRST_MS, PRIORITY_RETRY_MAX_MS } from './priorities/priorityMatcher';
import { DEFAULT_LLM_SETTINGS, type LlmSettings } from '../shared/web/types/settings';
import { createOllamaCatalogRetry, ollamaRetryActive } from './ollamaCatalogRetry';

/** A clock whose timers run only when the test says so: no real waits. */
function manualClock() {
  const timers: { fn: () => void; ms: number }[] = [];
  return {
    timers,
    clock: {
      setTimeout: (fn: () => void, ms: number) => {
        const timer = { fn, ms };
        timers.push(timer);
        return timer;
      },
      clearTimeout: (handle: unknown) => {
        const i = timers.indexOf(handle as (typeof timers)[number]);
        if (i >= 0) timers.splice(i, 1);
      },
    },
    /** Runs the one pending timer and lets its read settle. */
    async fire() {
      expect(timers).toHaveLength(1);
      timers.shift()!.fn();
      for (let i = 0; i < 10; i++) await Promise.resolve();
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

/** The user's Ollama: refuses while stopped, then answers with one model that can use tools. */
function switchableOllama() {
  let running = false;
  const transport = (async (url: string, init?: RequestInit) => {
    if (!running) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    const path = new URL(url).pathname;
    const body =
      path === '/api/version'
        ? { version: '0.13.0' }
        : path === '/api/tags'
          ? { models: [{ name: 'qwen3:14b', digest: 'd', modified_at: '2026-12-01T10:00:00Z' }] }
          : path === '/api/show' && init?.method === 'POST'
            ? { capabilities: ['completion', 'tools'] }
            : {};
    const res = Response.json(body);
    Object.defineProperty(res, 'url', { value: url });
    return res;
  }) as unknown as typeof fetch;
  return { transport, start: () => (running = true) };
}

afterEach(() => resetOllamaCatalogCache());

// Value: protects=inbox-priorities "tries again later" + "Matching waits until Ollama is running." (D4): matching on
// Ollama resumes by itself once Ollama runs; fails_when=a not-running catalog is never read again without user action,
// the backoff ignores the matcher's retry bounds, or reads go on after the vendor changes; seam=createOllamaCatalogRetry
describe('createOllamaCatalogRetry', () => {
  it('not running then running re-enables matching without user action', async () => {
    const ollama = switchableOllama();
    const { timers, clock, fire } = manualClock();
    let matchingRechecks = 0;
    onOllamaDefaultsChange(() => matchingRechecks++);
    await readOllamaCatalog({ refresh: true, transport: ollama.transport });
    expect(cachedOllamaCatalog()?.state).toBe('not-running');
    const rechecksWhileStopped = matchingRechecks;

    const retry = createOllamaCatalogRetry({
      active: () => true,
      read: () => readOllamaCatalog({ refresh: true, transport: ollama.transport }),
      clock,
    });
    retry.check();
    retry.check(); // one timer at a time
    expect(timers.map((t) => t.ms)).toEqual([PRIORITY_RETRY_FIRST_MS]);
    await fire();
    // Still stopped: the next read waits twice as long, and matching is not disturbed.
    expect(timers.map((t) => t.ms)).toEqual([PRIORITY_RETRY_FIRST_MS * 2]);
    expect(matchingRechecks).toBe(rechecksWhileStopped);

    ollama.start();
    await fire();
    expect(cachedOllamaCatalog()?.state).toBe('running');
    // The read that found Ollama running is what makes matching check its route again.
    expect(matchingRechecks).toBe(rechecksWhileStopped + 1);
    expect(timers).toEqual([]);
  });

  it('caps the wait at the matcher maximum, and stops when Ollama is no longer the vendor', async () => {
    const ollama = switchableOllama();
    const { timers, clock, fire } = manualClock();
    let active = true;
    let reads = 0;
    const retry = createOllamaCatalogRetry({
      active: () => active,
      read: () => {
        reads++;
        return readOllamaCatalog({ refresh: true, transport: ollama.transport });
      },
      clock,
    });
    retry.check();
    for (let i = 0; i < 12; i++) await fire();
    expect(timers.map((t) => t.ms)).toEqual([PRIORITY_RETRY_MAX_MS]);
    expect(reads).toBe(12);
    // The vendor changed: the due timer reads nothing and sets no other.
    active = false;
    await fire();
    expect(reads).toBe(12);
    expect(timers).toEqual([]);
    retry.check();
    expect(timers).toEqual([]);
    // Back on Ollama, the wait starts again from the first step.
    active = true;
    retry.check();
    expect(timers.map((t) => t.ms)).toEqual([PRIORITY_RETRY_FIRST_MS]);
    retry.stop();
    expect(timers).toEqual([]);
    retry.check();
    expect(timers).toEqual([]);
  });
});

// Value: protects=the final review finding that the Ollama re-read kept running while the matching switch was off;
// fails_when=main's `active()` reads only the vendor, so a switched-off matcher still reads Ollama on the backoff;
// seam=ollamaRetryActive, main's `active()` for createOllamaCatalogRetry
describe('ollamaRetryActive', () => {
  const settings = (backend: LlmSettings['ask']['backend'], priorityMatching: boolean): LlmSettings => ({
    ...DEFAULT_LLM_SETTINGS,
    priorityMatching,
    ask: { ...DEFAULT_LLM_SETTINGS.ask, backend },
  });

  it('is active only while Ollama is the vendor and the matching switch is on', () => {
    expect(ollamaRetryActive(settings('ollama', true))).toBe(true);
    expect(ollamaRetryActive(settings('ollama', false))).toBe(false);
    expect(ollamaRetryActive(settings('openrouter', true))).toBe(false);
    expect(ollamaRetryActive(settings('anthropic', false))).toBe(false);
  });
});
