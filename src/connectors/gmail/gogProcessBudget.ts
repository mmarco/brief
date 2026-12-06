/**
 * How many gog processes the whole backfill worker may run at once
 * (show-import-progress D6). Each Gmail run fans out to GOG_FETCH_CONCURRENCY
 * processes; while every Google source shared one lane that was also the
 * worker's bound. Now each Gmail account has its own queue, so their runners
 * share this one budget and two accounts never double the Mac's process and
 * memory load. A slot is held around one spawn only, never across a retry's
 * backoff wait.
 */

/** How many gog fetches one Gmail run keeps in flight, and the worker-wide process budget. */
export const GOG_FETCH_CONCURRENCY = 10;

/** A first-in, first-out counting semaphore. */
export class ProcessBudget {
  private free: number;
  private readonly waiting: { grant: () => void; reject: (err: unknown) => void }[] = [];

  constructor(slots: number) {
    this.free = slots;
  }

  /** Resolve with a release function once a slot is free; an aborted wait leaves the queue. */
  acquire(signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted();
    if (this.free > 0) {
      this.free--;
      return Promise.resolve(this.releaser());
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        grant: () => {
          signal?.removeEventListener('abort', onAbort);
          resolve(this.releaser());
        },
        reject,
      };
      const onAbort = (): void => {
        const at = this.waiting.indexOf(waiter);
        if (at >= 0) this.waiting.splice(at, 1);
        reject(signal?.reason ?? new DOMException('aborted', 'AbortError'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiting.push(waiter);
    });
  }

  private releaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next) next.grant();
      else this.free++;
    };
  }
}

let budget = new ProcessBudget(GOG_FETCH_CONCURRENCY);

/** The backfill worker's one gog process budget. */
export function gogProcessBudget(): ProcessBudget {
  return budget;
}

export function setGogProcessBudgetForTests(next: ProcessBudget): void {
  budget = next;
}
