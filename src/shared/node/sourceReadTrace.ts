import { AsyncLocalStorage } from 'node:async_hooks';
import type { SourceKind } from '../web/sourceDescriptors';
import { BrowserNeedsUpdateError } from './browser-session/errors';

// A validated Gmail list, history, or retained-message verification page.
export const GMAIL_MAILBOX_PAGE = 'gmail.mailboxPage';
export const WHATSAPP_SYNC = 'whatsapp.sync';

const trace = new AsyncLocalStorage<Set<string>>();

export function runWithSourceReadTrace<T>(reads: Set<string>, run: () => Promise<T>): Promise<T> {
  return trace.run(reads, run);
}

export function observeSourceRead(operation: string): void {
  trace.getStore()?.add(operation);
}

/** Acquisition clients have a fixed, code-owned method surface. No arguments or results enter the trace. */
export function traceReadClient<T extends object>(source: SourceKind, client: T): T {
  return new Proxy(client, {
    get(target, name) {
      const method: unknown = Reflect.get(target, name, target);
      if (typeof name !== 'string' || typeof method !== 'function') return method;
      const operation = source + '.' + name;
      return (...args: unknown[]): unknown => {
        const result: unknown = Reflect.apply(method, target, args);
        if (!(result instanceof Promise)) return result;
        return result.then(
          (value) => {
            observeSourceRead(operation);
            return value;
          },
          (error: unknown) => {
            if (
              error instanceof BrowserNeedsUpdateError &&
              error.code === 'source-needs-update' &&
              !error.where.startsWith('items.') &&
              !error.recoveryOperation
            )
              error.recoveryOperation = operation;
            throw error;
          },
        );
      };
    },
  });
}

export class SourceReadIncompatibleError extends Error {
  readonly code = 'source-needs-update';
  constructor(readonly recoveryOperation: string) {
    super('Source reader received an incompatible response');
  }
}
