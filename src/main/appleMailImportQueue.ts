/** Preserve each explicit reimport's intent while one source worker owns the store. */
export interface AppleMailImportRequest {
  activate: boolean;
  days: number;
}
export class AppleMailImportQueue {
  private tail: Promise<void> | null = null;
  private abort: AbortController | null = null;
  private epoch = 0;
  constructor(private readonly perform: (request: AppleMailImportRequest, signal: AbortSignal) => Promise<void>) {}
  get pending(): Promise<void> | null {
    return this.tail;
  }
  cancel(): void {
    this.epoch++;
    this.abort?.abort();
  }
  run(request: AppleMailImportRequest, enqueue = false): Promise<void> {
    if (this.tail && !request.activate && !enqueue) return this.tail;
    const previous = this.tail,
      epoch = this.epoch,
      captured = { ...request };
    const run = (async () => {
      await previous?.catch(() => {});
      if (epoch !== this.epoch) throw new Error('Apple Mail import cancelled');
      const abort = new AbortController();
      this.abort = abort;
      try {
        await this.perform(captured, abort.signal);
        abort.signal.throwIfAborted();
      } finally {
        if (this.abort === abort) this.abort = null;
      }
    })();
    this.tail = run;
    void run
      .finally(() => {
        if (this.tail === run) this.tail = null;
      })
      .catch(() => {});
    return run;
  }
}
