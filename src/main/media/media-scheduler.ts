/**
 * One active conversion; current selected representations alone hold leases.
 * A reader's selections run before a Contact conversation's thumbnails (D106),
 * which wait in their own, larger queue.
 */
import { MEDIA_POLICY } from './media-policy';
interface Lease<T> {
  resolve(value: T): void;
  reject(error: Error): void;
}
export type MediaPriority = 'normal' | 'low';
interface Job<T> {
  key: string;
  leases: Map<string, Lease<T>>;
  abort: AbortController;
  run(signal: AbortSignal): Promise<T>;
  done: Promise<void>;
  finish(): void;
  priority: MediaPriority;
}
export class MediaScheduler<T> {
  private jobs = new Map<string, Job<T>>();
  private tokens = new Map<string, Job<T>>();
  private active: Job<T> | null = null;
  private queue: Job<T>[] = [];
  private low: Job<T>[] = [];
  private closed = false;
  acquire(
    key: string,
    token: string,
    run: (signal: AbortSignal) => Promise<T>,
    priority: MediaPriority = 'normal',
  ): Promise<T> {
    if (this.closed) return Promise.reject(Error('preview-unavailable'));
    if (this.tokens.has(token)) return Promise.reject(Error('preview-request-invalid'));
    let job = this.jobs.get(key);
    if (!job) {
      const queue = priority === 'low' ? this.low : this.queue;
      if (this.active && queue.length >= (priority === 'low' ? MEDIA_POLICY.thumbnailQueue : MEDIA_POLICY.queue))
        return Promise.reject(Error('preview-queue-limit'));
      let finish = () => {};
      const done = new Promise<void>((resolve) => {
        finish = resolve;
      });
      job = { key, leases: new Map(), abort: new AbortController(), run, done, finish, priority };
      this.jobs.set(key, job);
      queue.push(job);
    }
    const selected = job;
    const result = new Promise<T>((resolve, reject) => {
      selected.leases.set(token, { resolve, reject });
      this.tokens.set(token, selected);
    });
    this.pump();
    return result;
  }
  async release(token: string): Promise<void> {
    const job = this.tokens.get(token);
    if (!job) return;
    this.tokens.delete(token);
    job.leases.get(token)?.reject(Error('preview-cancelled'));
    job.leases.delete(token);
    if (job.leases.size) return;
    job.abort.abort();
    // Remove dedupe authority immediately; a successor can queue under the same
    // key, but cannot start until the retiring job has exited and cleaned up.
    if (this.jobs.get(job.key) === job) this.jobs.delete(job.key);
    if (job !== this.active) {
      this.queue = this.queue.filter((item) => item !== job);
      this.low = this.low.filter((item) => item !== job);
      job.finish();
      return;
    }
    await job.done;
  }
  async stop(): Promise<void> {
    this.closed = true;
    const active = this.active;
    await Promise.all([...this.tokens.keys()].map((token) => this.release(token)));
    await active?.done;
  }
  get pending(): number {
    return this.queue.length + this.low.length;
  }
  private pump(): void {
    if (this.active || this.closed) return;
    const job = this.queue.shift() ?? this.low.shift();
    if (!job) return;
    this.active = job;
    // An injected runner may throw before returning its promise. Retire it just
    // like an asynchronous failure so the next selection cannot be stranded.
    void (async () => job.run(job.abort.signal))()
      .then(
        (value) => {
          if (!job.abort.signal.aborted) for (const lease of job.leases.values()) lease.resolve(value);
        },
        (error) => {
          for (const lease of job.leases.values())
            lease.reject(error instanceof Error ? error : Error('preview-failed'));
        },
      )
      .finally(() => {
        for (const token of job.leases.keys()) if (this.tokens.get(token) === job) this.tokens.delete(token);
        job.leases.clear();
        if (this.jobs.get(job.key) === job) this.jobs.delete(job.key);
        this.active = null;
        job.finish();
        this.pump();
      });
  }
}
