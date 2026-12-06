/** Process-local invalidation only. SQLite generations remain the authority.
 * Weak observers cannot keep a discarded ingestion owner (or its payloads) alive.
 */
export interface SourceLifecycleObserver {
  discardSourceBuffers(accountId: string): void;
}
const observers = new WeakMap<object, Set<WeakRef<SourceLifecycleObserver>>>();
export function observeSourceLifecycle(owner: object, observer: SourceLifecycleObserver): void {
  let entries = observers.get(owner);
  if (!entries) {
    entries = new Set();
    observers.set(owner, entries);
  }
  for (const entry of entries) if (!entry.deref()) entries.delete(entry);
  entries.add(new WeakRef(observer));
}
export function invalidateSourceBuffers(owner: object, accountId: string): void {
  const pending = deferred.get(owner);
  if (pending) {
    pending.add(accountId);
    return;
  }
  const entries = observers.get(owner);
  if (!entries) return;
  for (const entry of entries) {
    const observer = entry.deref();
    if (observer) observer.discardSourceBuffers(accountId);
    else entries.delete(entry);
  }
}

/** Wrap a synchronous transaction: discard buffered payloads only after commit.
 * On rollback even process-local observers see no partial group acceptance. */
const deferred = new WeakMap<object, Set<string>>();
export function deferSourceInvalidation<T>(owner: object, commit: () => T): T {
  if (deferred.has(owner)) return commit();
  const pending = new Set<string>();
  deferred.set(owner, pending);
  let result: T;
  try {
    result = commit();
  } finally {
    deferred.delete(owner);
  }
  for (const id of pending) invalidateSourceBuffers(owner, id);
  return result;
}
