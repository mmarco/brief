/**
 * The browser preview's stand-in for the preload bridge (`window.brief`).
 *
 * It is built the way `src/preload/index.ts` builds the real one: one function
 * per request in `REQUEST_CHANNELS`, one subscriber per event in
 * `EVENT_CHANNELS`, plus `platform` and `backgroundReads`. A request with a
 * preview handler answers from it; any other request logs its name once and
 * stays pending, so its screen shows a loading state instead of failing.
 *
 * Nothing here reaches Electron, main, a worker or the profile. Dev only: see
 * README.md in this folder.
 */
import { BACKGROUND_READ_REQUEST_NAMES, EVENT_CHANNELS, REQUEST_CHANNELS } from '../../shared/web/ipc/channels.js';
import type { BriefApi, RequestArgs, RequestName, RequestResult } from '../../shared/web/ipc/contract.js';

/** A preview answer for one request, typed by the IPC contract. */
export type PreviewHandlers = {
  [K in RequestName]?: (...args: RequestArgs<K>) => RequestResult<K> | Promise<RequestResult<K>>;
};

export interface PreviewBridge {
  api: BriefApi;
  /** Requests a screen made that have no preview handler, in first-call order. */
  unhandled: ReadonlySet<string>;
}

export function createPreviewBridge(
  handlers: PreviewHandlers,
  options: { platform?: 'darwin' | 'win32'; warn?: (message: string) => void } = {},
): PreviewBridge {
  const warn = options.warn ?? ((message: string) => console.warn(message));
  const unhandled = new Set<string>();
  const table = handlers as Record<string, ((...args: unknown[]) => unknown) | undefined>;

  const request =
    (name: string) =>
    async (...args: unknown[]): Promise<unknown> => {
      const handler = table[name];
      if (handler) return structuredClone(await handler(...args));
      if (!unhandled.has(name)) {
        unhandled.add(name);
        warn(`[preview] no preview data for ${name}; it stays pending`);
      }
      return new Promise<never>(() => {});
    };

  const api: Record<string, unknown> = { platform: options.platform ?? 'darwin' };
  for (const name of Object.keys(REQUEST_CHANNELS)) api[name] = request(name);
  api.backgroundReads = Object.fromEntries(BACKGROUND_READ_REQUEST_NAMES.map((name) => [name, request(name)]));
  for (const name of Object.keys(EVENT_CHANNELS)) {
    // The preview never changes, so no event ever fires.
    api[name] = () => () => {};
  }
  return { api: api as BriefApi, unhandled };
}
