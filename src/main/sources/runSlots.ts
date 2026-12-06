/**
 * One place for every in-flight source run (task 11.1), keyed by a stable
 * name: `gmail`, `gmail:files`, `imessage`, `imessage:files`,
 * `apple-mail:files`, `google-calendar`, `google-contacts`, `apple-notes`,
 * `apple-contacts`, `apple-calendar:<account id>`.
 *
 * A key holds two things that live on different clocks:
 *   - an AbortController, held from the moment an operation starts (a Google
 *     sign-in holds it before any import runs) until that operation drops it;
 *   - the run's promise, tracked while the import itself is in flight.
 * Cancel, Disconnect, quiesce and quit iterate the slots instead of naming
 * each run, so a new source cannot be forgotten at quit.
 */
export class RunSlots {
  private readonly controllers = new Map<string, AbortController>();
  private readonly runs = new Map<string, Promise<unknown>>();

  // ─── controllers ────────────────────────────────────────────────────────
  /** The controller an operation holds under `key`, if any. */
  controller(key: string): AbortController | null {
    return this.controllers.get(key) ?? null;
  }
  hold(key: string, controller: AbortController): void {
    this.controllers.set(key, controller);
  }
  /** Release `key`, but only if `controller` is still the one held there. */
  drop(key: string, controller: AbortController): void {
    if (this.controllers.get(key) === controller) this.controllers.delete(key);
  }
  abort(key: string): void {
    this.controllers.get(key)?.abort();
  }
  abortPrefix(prefix: string): void {
    for (const key of this.keys(prefix)) this.abort(key);
  }
  abortAll(): void {
    for (const controller of this.controllers.values()) controller.abort();
  }

  // ─── runs ───────────────────────────────────────────────────────────────
  /** The run in flight under `key`, to join instead of starting a second. */
  running<T = unknown>(key: string): Promise<T> | null {
    return (this.runs.get(key) as Promise<T> | undefined) ?? null;
  }
  /** Track `promise` under `key` until it settles; a newer run is never freed by an older one. */
  track<T>(key: string, promise: Promise<T>): Promise<T> {
    this.runs.set(key, promise);
    const free = (): void => {
      if (this.runs.get(key) === promise) this.runs.delete(key);
    };
    promise.then(free, free);
    return promise;
  }
  /** Single flight: join the run under `key`, or start `work` and track it. */
  run<T>(key: string, work: () => Promise<T>): Promise<T> {
    return this.running<T>(key) ?? this.track(key, work());
  }

  /** Wait for the run under `key`, if any; its failure is not rethrown. */
  async settle(key: string): Promise<void> {
    await this.settleKeys([key]);
  }
  /** Wait for every run in flight now (quit); a run's failure is not rethrown. */
  async settleAll(): Promise<void> {
    await this.settleKeys([...this.runs.keys()]);
  }

  /** Every key holding a controller or a run, optionally under a prefix. */
  keys(prefix = ''): string[] {
    return [...new Set([...this.controllers.keys(), ...this.runs.keys()])].filter((k) => k.startsWith(prefix));
  }

  private async settleKeys(keys: readonly string[]): Promise<void> {
    await Promise.allSettled(keys.map((key) => this.runs.get(key)).filter((p): p is Promise<unknown> => !!p));
  }
}
