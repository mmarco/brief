/**
 * Pure reader forwards (refactoring-roadmap-2026-10 D11): a request whose
 * declaration carries `read: '<read name>'` (src/shared/web/ipc/contract.ts)
 * is answered here, by that reader read and nothing else. No domain module
 * writes a handler for it; compose.ts merges `forwardHandlers` with the
 * domains', so a forward that a domain also handles is a duplicate (a type
 * error and a startup error).
 *
 *   window ── registerAll: sender check, zod args ── forward(name)
 *                                                      │ need(): the database is open
 *                                                      ▼
 *                                         reader().read(read, ...args)
 *
 * A read that needs main's own state (a fence on account generations, the
 * Mac's region, main's clock, a live overlay) is not a forward: its domain
 * module writes the handler.
 */
import {
  REQUESTS,
  type ForwardRead,
  type ForwardRequestName,
  type ParsedArgs,
  type RequestResult,
} from '../../shared/web/ipc/contract';
import { READS, type ReaderPort, type ReadArgs, type ReadName, type ReadResult } from '../workers/reader-protocol';
import type { HandlersFor, Impl } from './registry';

/**
 * Why a forward does not fit its read, or `true`. The assignment below fails
 * the typecheck at the request's name: its read must exist, the request's
 * validated arguments must fit the read's, and the read's result must fit the
 * request's declared result.
 */
type Fits<K extends ForwardRequestName> =
  ForwardRead<K> extends infer N extends ReadName
    ? [ParsedArgs<K>] extends [ReadArgs<N>]
      ? [ReadResult<N>] extends [RequestResult<K>]
        ? true
        : "its read's result does not fit this request's result"
      : 'its arguments do not fit its read'
    : 'its read is not in READS';
const _forwardsFit: { [K in ForwardRequestName]: true } = {} as { [K in ForwardRequestName]: Fits<K> };
void _forwardsFit;

export interface ForwardDeps {
  /** Throws while the database is closed (before boot, after quit). */
  need: () => unknown;
  /** The reader port; asked only after `need`. */
  reader: () => ReaderPort;
}

/** The handler of one forwarded request: check the database is open, then ask its read. */
export function forward<K extends ForwardRequestName>(name: K, deps: ForwardDeps): Impl<K> {
  const read = REQUESTS[name].read as ReadName;
  // The fit is checked per request by `Fits` above; here the name is only known as some ReadName.
  const handler = (_event: unknown, ...args: unknown[]): Promise<unknown> => {
    deps.need();
    return deps.reader().read(read, ...(args as ReadArgs<ReadName>));
  };
  return handler as unknown as Impl<K>;
}

/** One handler for every request the contract declares as a reader forward. */
export function forwardHandlers(deps: ForwardDeps): HandlersFor<ForwardRequestName> {
  const out: Record<string, unknown> = {};
  for (const [name, spec] of Object.entries(REQUESTS)) {
    const read: unknown = 'read' in spec ? spec.read : undefined;
    if (typeof read !== 'string') continue;
    if (!Object.hasOwn(READS, read)) throw new Error(`IPC request ${name} forwards to unknown read ${read}`);
    out[name] = forward(name as ForwardRequestName, deps);
  }
  return out as HandlersFor<ForwardRequestName>;
}
