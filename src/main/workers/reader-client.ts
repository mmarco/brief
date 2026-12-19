/**
 * Main's side of the reader utilityProcess (move-list-reads-off-main). Forks
 * on the first read and schedules the window's reads (refactoring-roadmap-2026-10
 * D5): the worker answers one read at a time in arrival order, so main holds
 * the queue and sends it one read at a time, choosing which.
 *
 *   read() ──▶ queued twin? ──▶ share its promise
 *         └──▶ queue ──(worker free)──▶ pickNext ──▶ worker ──▶ reply ──▶ next
 *
 * The rules are pure functions in readerQueue.ts: identical queued reads
 * share one answer, pages and details go before counts and summaries (a count
 * waiting 2 s goes among the pages), a read past its own deadline fails
 * alone, and the worker is ended only when the read it is answering has had
 * no reply within the deadline. The next read after that forks a fresh one.
 * gstack-shortcut(dec-5d1ad01f): UtilityClient has no per-request deadline,
 * so this client applies its own, as RetrievalClient does.
 */
import { UtilityClient, type ForkFn } from './utility-client';
import {
  READ_PRIORITY,
  type ReadArgs,
  type ReadName,
  type ReaderPort,
  type ReaderReply,
  type ReaderRequest,
  type ReadResult,
} from './reader-protocol';
import { pickNext, readKey, type ReadPriority } from './readerQueue';

export const READER_DEADLINE_MS = 30_000;

interface Entry {
  key: string;
  name: ReadName;
  args: unknown[];
  priority: ReadPriority;
  askedAt: number;
  seq: number;
  promise: Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  /** Its deadline: from when it was asked, or from the latest identical read that joined it; cleared when it settles. */
  timer: ReturnType<typeof setTimeout>;
  /** Settled (answered, failed or past its deadline): a late reply settles nothing. */
  done: boolean;
}

/** The read the worker is answering, with the timer that ends the worker if it never replies. */
interface Flight {
  entry: Entry;
  liveness: ReturnType<typeof setTimeout>;
}

export class ReaderClient implements ReaderPort {
  private readonly client: UtilityClient<ReaderReply>;
  /** The clock for aging and deadlines (vitest's fake timers fake it too). */
  private readonly now = (): number => Date.now();
  private closed = false;
  private seq = 0;
  /** Asked and not yet sent, in arrival order. */
  private queue: Entry[] = [];
  /** Queued reads by key, so an identical one shares the answer. */
  private readonly byKey = new Map<string, Entry>();
  /** The read the worker is answering; it stays until the worker replies, even past its own deadline. */
  private inFlight: Flight | null = null;
  private dispatchScheduled = false;
  /** Errors the worker answered with; any other failure of a sent read means the worker is gone. */
  private readonly replyErrors = new WeakSet<Error>();

  constructor(
    workerPath: string,
    dbPath: string,
    private readonly deadlineMs = READER_DEADLINE_MS,
    fork?: ForkFn,
    label = 'reader',
    private readonly automaticDownloads?: () => import('../../shared/web/messageAttachmentSize.js').AutomaticDownloadOverrides,
  ) {
    this.client = new UtilityClient<ReaderReply>({
      workerPath,
      serviceName: `Brief ${label}`,
      label,
      fork,
      env: () => ({ ...process.env, BRIEF_READER_DB: dbPath }) as Record<string, string>,
      route: (msg) => {
        if (msg.type === 'result') return { id: msg.id, value: msg.value };
        const error = new Error(msg.code);
        this.replyErrors.add(error);
        return { id: msg.id, error };
      },
    });
  }

  read<K extends ReadName>(name: K, ...args: ReadArgs<K>): Promise<ReadResult<K>> {
    if (this.closed) return Promise.reject(Error('reader-closed'));
    const key = readKey(name, args);
    const twin = this.byKey.get(key);
    if (twin) {
      // The joining caller's own deadline counts from now, so a twin queued for a while cannot fail it early.
      clearTimeout(twin.timer);
      twin.timer = setTimeout(() => this.expire(twin), this.deadlineMs);
      return twin.promise as Promise<ReadResult<K>>;
    }
    let resolve!: (value: unknown) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<unknown>((done, fail) => {
      resolve = done;
      reject = fail;
    });
    const askedAt = this.now();
    const entry: Entry = {
      key,
      name,
      args,
      priority: READ_PRIORITY[name],
      askedAt,
      seq: ++this.seq,
      promise,
      resolve,
      reject,
      done: false,
      timer: setTimeout(() => this.expire(entry), this.deadlineMs),
    };
    this.queue.push(entry);
    this.byKey.set(key, entry);
    this.scheduleDispatch();
    return promise as Promise<ReadResult<K>>;
  }

  async stop(): Promise<void> {
    this.closed = true;
    this.failQueued(Error('reader-closed'));
    if (this.inFlight) clearTimeout(this.inFlight.liveness);
    await this.client.dispose();
  }

  /**
   * An idle worker gets its next read on the next turn rather than at once,
   * so reads asked in the same instant (two views refreshing on one event)
   * are still queued and share one answer, and the first of a burst does not
   * jump the priority order. A busy worker gets its next read as it replies.
   */
  private scheduleDispatch(): void {
    if (this.dispatchScheduled || this.inFlight || this.closed) return;
    this.dispatchScheduled = true;
    setTimeout(() => {
      this.dispatchScheduled = false;
      this.dispatch();
    }, 0);
  }

  private dispatch(): void {
    if (this.inFlight || this.closed) return;
    const index = pickNext(this.queue, this.now());
    const entry = this.queue[index];
    if (!entry) return;
    this.queue.splice(index, 1);
    this.byKey.delete(entry.key);
    let result: Promise<unknown>;
    try {
      ({ result } = this.client.request<unknown>(
        (id) =>
          ({
            id,
            type: 'read',
            name: entry.name,
            args: entry.args,
            ...(this.automaticDownloads ? { automaticDownloads: this.automaticDownloads() } : {}),
          }) satisfies ReaderRequest,
      ));
    } catch (error) {
      // The worker could not be started: the reads waiting behind this one fail too, as after an exit.
      const reason = error instanceof Error ? error : Error('reader-unavailable');
      this.settle(entry, reason);
      this.failQueued(reason);
      return;
    }
    const flight: Flight = {
      entry,
      liveness: setTimeout(() => this.endSilentWorker(flight), this.deadlineMs),
    };
    this.inFlight = flight;
    result.then(
      (value) => this.finish(flight, undefined, value),
      (error: unknown) => this.finish(flight, error instanceof Error ? error : Error('reader-unavailable')),
    );
  }

  private finish(flight: Flight, error: Error | undefined, value?: unknown): void {
    clearTimeout(flight.liveness);
    if (this.inFlight === flight) this.inFlight = null;
    this.settle(flight.entry, error, value);
    // The worker exited or was ended while answering: the reads waiting behind it fail too, as
    // the spec's "pending reads fail" says, rather than forking one doomed worker per queued read.
    if (error && !this.replyErrors.has(error)) this.failQueued(error);
    this.dispatch();
  }

  private settle(entry: Entry, error: Error | undefined, value?: unknown): void {
    if (entry.done) return;
    entry.done = true;
    clearTimeout(entry.timer);
    if (this.byKey.get(entry.key) === entry) this.byKey.delete(entry.key);
    if (error) entry.reject(error);
    else entry.resolve(value);
  }

  /** One read past its own deadline fails alone; the worker keeps answering. */
  private expire(entry: Entry): void {
    const index = this.queue.indexOf(entry);
    if (index >= 0) this.queue.splice(index, 1);
    this.settle(entry, Error('reader-timeout'));
  }

  /**
   * The read being answered has had no reply within the deadline: end the worker and fail what
   * waits. The timer alone decides (it is monotonic); a wall-clock re-check would keep a wedged
   * worker alive for as long as the system clock was stepped back.
   */
  private endSilentWorker(flight: Flight): void {
    if (this.inFlight !== flight) return;
    const reason = Error('reader-timeout');
    this.failQueued(reason);
    // Rejects the in-flight request, whose finish() frees the slot; the next read forks a fresh worker.
    void this.client.terminateAndSettle(reason);
  }

  private failQueued(reason: Error): void {
    const queued = this.queue;
    this.queue = [];
    for (const entry of queued) this.settle(entry, reason);
  }
}
