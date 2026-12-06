import type { PreviewHandlers } from '../../src/renderer/preview/bridge';
import { BACKGROUND_READ_REQUEST_NAMES, EVENT_CHANNELS, REQUEST_CHANNELS } from '../../src/shared/web/ipc/channels';
import type { BriefApi, EventName, RequestName } from '../../src/shared/web/ipc/contract';
import type { SandboxRuntime } from './runtime';

export function sandboxBridge(
  handlers: PreviewHandlers,
  runtime: SandboxRuntime,
  platform: 'darwin' | 'win32',
): BriefApi {
  // The channel lists define every public member. Each implementation is checked against PreviewHandlers.
  const table = handlers as Record<string, ((...args: unknown[]) => unknown) | undefined>;
  const request =
    (name: RequestName) =>
    async (...args: unknown[]) => {
      const handler = table[name];
      if (!handler) {
        const message = 'This sandbox action is unavailable: ' + name;
        console.warn(message);
        runtime.notify(message);
        throw new Error(message);
      }
      return structuredClone(await handler(...args));
    };
  const requests = Object.keys(REQUEST_CHANNELS) as RequestName[];
  const events = Object.keys(EVENT_CHANNELS) as EventName[];
  return Object.assign(
    { platform, backgroundReads: Object.fromEntries(BACKGROUND_READ_REQUEST_NAMES.map((k) => [k, request(k)])) },
    Object.fromEntries(requests.map((k) => [k, request(k)])),
    Object.fromEntries(events.map((k) => [k, runtime.subscribe.bind(runtime, k)])),
  ) as unknown as BriefApi;
}
