/** Test-only: register a domain's handlers (every other request a stub) through the real registry. */
import { mergeHandlers, registerAll, type Handlers, type SenderCheck } from '../registry';
import { REQUESTS, type RequestName } from '../../../shared/web/ipc/contract';
import { forwardHandlers } from '../forward';
import type { ReaderPort } from '../../workers/reader-protocol';

export const TEST_RENDERER = 'file:///Brief.app/renderer/index.html';
const contents = { id: 1 };
const check: SenderCheck = { rendererUrl: () => TEST_RENDERER, isBriefWindow: (c) => c === (contents as never) };
export const briefEvent = {
  sender: contents,
  senderFrame: { url: `${TEST_RENDERER}#/contacts`, parent: null },
} as never;

/**
 * A domain's handlers with the contract's pure reader forwards (src/main/ipc/forward.ts)
 * built on the same database and reader, merged as compose.ts merges them in Brief:
 * a domain handler that duplicates a forward is refused here as it is at boot.
 */
export function withForwards<D extends { db: () => unknown; reader: () => ReaderPort }>(
  create: (deps: D) => Partial<Handlers>,
  deps: D,
): Partial<Handlers> {
  const forwards = forwardHandlers({
    need: () => {
      if (!deps.db()) throw new Error('DB not open');
    },
    reader: deps.reader,
  });
  // Typed as plain objects: the parts are partial, so only the runtime check can name a duplicate here.
  return mergeHandlers<object[]>(forwards, create(deps)) as Partial<Handlers>;
}

/** Existing domain fixtures describe macOS; Windows boundary tests select win32 explicitly. */
export function registered(domain: Partial<Handlers>, platform: string = 'darwin') {
  const stubs = Object.fromEntries(
    (Object.keys(REQUESTS) as RequestName[]).map((name) => [
      name,
      () => {
        throw new Error(`stub ${name}`);
      },
    ]),
  );
  const map = new Map<string, (event: never, ...args: unknown[]) => unknown>();
  registerAll(
    { handle: (channel, fn) => map.set(channel, fn as never) },
    { ...stubs, ...domain } as Handlers,
    check,
    undefined,
    platform,
  );
  return <T = unknown>(name: RequestName, ...args: unknown[]): T =>
    map.get(REQUESTS[name].channel)!(briefEvent, ...args) as T;
}
