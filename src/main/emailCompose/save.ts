/** One provider flight and one newest pending value. A failed/uncertain turn freezes the queue. */
export class ComposeSaveQueue<T> {
  private pending: T | undefined;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private blocked = false;
  private stopped = false;
  constructor(
    private readonly run: (value: T) => Promise<boolean>,
    private readonly failed: (error: unknown) => void = () => {},
  ) {}
  schedule(value: T): void {
    if (this.stopped || this.blocked) return;
    this.pending = value;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.running)
      this.timer = setTimeout(() => {
        this.timer = null;
        void this.flush();
      }, 2_000);
  }
  resume(): void {
    if (!this.stopped) this.blocked = false;
  }
  async pause(): Promise<void> {
    this.blocked = true;
    this.pending = undefined;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.running;
  }
  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.running) return this.running;
    if (this.stopped || this.blocked || this.pending === undefined) return;
    this.running = (async () => {
      while (!this.stopped && !this.blocked && this.pending !== undefined) {
        const value = this.pending;
        this.pending = undefined;
        try {
          if (!(await this.run(value))) this.blocked = true;
        } catch (error) {
          this.blocked = true;
          this.failed(error);
        }
      }
      if (this.blocked) this.pending = undefined;
    })();
    try {
      await this.running;
    } finally {
      this.running = null;
    }
  }
  async stop(): Promise<void> {
    this.stopped = true;
    this.pending = undefined;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.running;
  }
}
