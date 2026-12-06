/**
 * The renderer's one way to reach the preload bridge (refactoring-roadmap-2026-10,
 * M2). Components and hooks call `brief()` instead of naming `window.brief`, so
 * there is one place that knows where the bridge lives and one seam tests use.
 *
 * `brief()` reads `window.brief` on every call (the preload installs it before
 * any renderer code runs), unless a test installed a fake with
 * `setBriefForTests`. The fake is the object `brief()` returns, so a test may
 * patch it in place (`Object.assign(brief(), { … })`, `vi.spyOn(brief(), …)`).
 * Production code never calls the setter.
 */

/** The typed bridge the preload builds from the IPC contract (`src/preload/index.ts`). */
export type BriefApi = Window['brief'];

import { BACKGROUND_READ_REQUEST_NAMES } from '../../../shared/web/ipc/channels.js';

let testBrief: BriefApi | null = null;

export function brief(): BriefApi;
export function brief(lane: 'background'): BriefApi['backgroundReads'];
export function brief(lane: 'foreground' | 'background'): BriefApi | BriefApi['backgroundReads'];
export function brief(lane: 'foreground' | 'background' = 'foreground'): BriefApi | BriefApi['backgroundReads'] {
  const api = testBrief ?? window.brief;
  return lane === 'background' ? api.backgroundReads : api;
}

/**
 * Tests only: make `brief()` return `fake` (a partial bridge, typically
 * `vi.fn()` reads) until the next call; `null` restores the real bridge.
 * Typed loosely on purpose: a fake holds only the requests its test uses.
 */
export function setBriefForTests(fake: object | null): void {
  if (fake === null) {
    testBrief = null;
    return;
  }
  if ('backgroundReads' in fake) {
    testBrief = fake as BriefApi;
    return;
  }
  const api = fake as BriefApi;
  Object.defineProperty(api, 'backgroundReads', {
    value: Object.fromEntries(
      BACKGROUND_READ_REQUEST_NAMES.map((name) => [
        name,
        (...args: unknown[]) => {
          const method = (fake as Record<string, unknown>)[name];
          if (typeof method !== 'function') throw new Error(`Missing test read: ${name}`);
          return method(...args);
        },
      ]),
    ) as BriefApi['backgroundReads'],
  });
  testBrief = api;
}
