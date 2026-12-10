/**
 * The only place main registers an IPC handler (ipc-boundary spec, design.md
 * Decision 5). Each declared request gets exactly one handler, and every call
 * passes two checks before the handler runs:
 *
 *   1. the sender is the top frame of a Brief window showing Brief's own
 *      renderer, judged by origin and path with the `#` route ignored
 *      (the renderer uses a hash router);
 *   2. the arguments match the declared zod tuple. A mismatch throws
 *      `IpcArgumentError`, naming the request and the field, never the value.
 */
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import { requireSourceRequest } from '../platform/capabilities';
import {
  REQUESTS,
  backgroundReadEnvelope,
  type ParsedArgs,
  type RequestName,
  type RequestResult,
} from '../../shared/web/ipc/contract';
import { runWithReadLane } from './readContext';
import { mergeDisjoint, type Merged } from '../../shared/web/disjoint';

export type Impl<K extends RequestName> = (
  event: IpcMainInvokeEvent,
  ...args: ParsedArgs<K>
) => RequestResult<K> | Promise<RequestResult<K>>;
/** One handler per declared request: the type the composition root must satisfy. */
export type Handlers = { [K in RequestName]: Impl<K> };
export type HandlersFor<K extends RequestName> = { [P in K]: Impl<P> };
/**
 * What a domain module returns: each key a declared request, each value its
 * handler. A domain writes `return { … } satisfies DomainHandlers` and derives
 * its request union from the object (`keyof ReturnType<typeof createContentIpc>`),
 * so no domain keeps a list of request names by hand; an undeclared name is a
 * type error at its key.
 */
export type DomainHandlers = { [K in RequestName]?: Impl<K> };

export class IpcArgumentError extends Error {
  constructor(
    readonly request: string,
    readonly field: string,
  ) {
    super(`Invalid argument for ${request}: ${field}`);
    this.name = 'IpcArgumentError';
  }
}
export class IpcSenderError extends Error {
  constructor(readonly request: string) {
    super(`Refused ${request}: not Brief's window`);
    this.name = 'IpcSenderError';
  }
}

/**
 * Merge the domains' handler sets into the full `Handlers` the composition root
 * returns: a request handled twice fails the typecheck (the result names it)
 * and throws at startup; one handled nowhere fails the typecheck there and
 * registerAll refuses it at boot.
 */
export function mergeHandlers<T extends object[]>(...parts: T): Merged<T> {
  return mergeDisjoint('IPC request', ...parts);
}

/** Origin and path of a URL, without the query or the `#` route. File URLs compare by path. */
export function documentKey(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'file:' ? `file://${u.pathname}` : `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return null;
  }
}

export interface SenderCheck {
  /** The renderer document Brief loads, e.g. the dev server URL or the packaged index.html. */
  rendererUrl(): string | null;
  /** Whether the WebContents belongs to one of Brief's windows. */
  isBriefWindow(contents: WebContents): boolean;
}

export function isTrustedSender(
  event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>,
  check: SenderCheck,
): boolean {
  const frame = event.senderFrame;
  if (!frame || frame.parent !== null) return false;
  if (!check.isBriefWindow(event.sender)) return false;
  const expected = check.rendererUrl();
  if (expected === null) return false;
  const actual = documentKey(frame.url);
  return actual !== null && actual === documentKey(expected);
}

function fieldPath(error: { issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey> }> }): string {
  const path = error.issues[0]?.path ?? [];
  return path.length ? path.map(String).join('.') : '(arguments)';
}

export interface IpcLike {
  handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void;
}

/** A handler holding the main thread longer than this is logged (move-list-reads-off-main). */
export const SLOW_HANDLER_MS = 100;

export interface HandlerGuard {
  now: () => number;
  /** Receives only the request's name and the time held, never its arguments or result. */
  log: (line: string) => void;
}
const defaultGuard: HandlerGuard = { now: () => performance.now(), log: (line) => console.warn(line) };

/**
 * Requests that still run after the quit started: Undo of a send that the quit drains (REV-32, D4). The quit's compose
 * step drains that send before the database closes, and the composer shows Undo while the countdown runs.
 */
const DURING_QUIT: ReadonlySet<RequestName> = new Set<RequestName>(['composeUndo']);

/**
 * Register every declared request. Throws at startup when a request has no
 * handler or a handler answers no declared request.
 *
 * Main's thread also runs the window, so each handler's synchronous part is
 * timed: from the call until it returns a value or a promise. Time spent
 * awaiting another process is not counted, because nothing is held then.
 *
 * After the quit started (`quitting`), main stops the readers and closes the
 * database, so a request that arrives then is not run: its call stays open
 * and closes with the window. Main logs nothing for it. Only DURING_QUIT
 * requests still run.
 */
export function registerAll(
  ipc: IpcLike,
  handlers: Handlers,
  check: SenderCheck,
  guard: HandlerGuard = defaultGuard,
  platform: string = process.platform,
  quitting: () => boolean = () => false,
): void {
  const declared = Object.keys(REQUESTS) as RequestName[];
  const given = Object.keys(handlers);
  const missing = declared.filter((name) => !given.includes(name));
  const extra = given.filter((name) => !(declared as string[]).includes(name));
  if (missing.length || extra.length)
    throw new Error(
      `IPC handlers do not match the contract: missing ${missing.join(', ') || 'none'}; undeclared ${extra.join(', ') || 'none'}`,
    );
  for (const name of declared) {
    const spec = REQUESTS[name];
    const impl = handlers[name] as (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;
    ipc.handle(spec.channel, (event, ...args) => {
      if (!isTrustedSender(event, check)) throw new IpcSenderError(name);
      if (quitting() && !DURING_QUIT.has(name)) return new Promise<never>(() => undefined);
      let lane: 'foreground' | 'background' = 'foreground';
      if (args.length === 1 && typeof args[0] === 'object' && args[0] !== null && '__briefRead' in args[0]) {
        const envelope = backgroundReadEnvelope.safeParse(args[0]);
        if (!envelope.success || spec.execution === 'effect') throw new IpcArgumentError(name, '__briefRead');
        lane = 'background';
        args = envelope.data.__briefRead.args;
      }
      const parsed = spec.args.safeParse(args);
      if (!parsed.success) throw new IpcArgumentError(name, fieldPath(parsed.error));
      requireSourceRequest(platform, name, parsed.data);
      const started = guard.now();
      try {
        return runWithReadLane(lane, () => impl(event, ...(parsed.data as unknown[])));
      } finally {
        const held = guard.now() - started;
        if (held > SLOW_HANDLER_MS) guard.log(`[ipc] ${name} held the main thread ${Math.round(held)} ms`);
      }
    });
  }
}
