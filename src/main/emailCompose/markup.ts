import { Worker } from 'node:worker_threads';
import type { EmailRenderResult, EmailImportResult } from '../../shared/node/emailMarkup';
import type { EmailReplyQuoteResult } from '../../shared/node/emailReplyQuote';
import { markupJobSchema, markupReplySchema, type EmailMarkupJob, type EmailMarkupReply } from './markup-protocol';

export class EmailMarkupError extends Error {
  constructor(readonly code: 'markup-superseded' | 'markup-unavailable' | 'markup-stopped' | 'markup-invalid-input') {
    super(code);
  }
}
interface Pending {
  job: EmailMarkupJob;
  resolve: (reply: EmailMarkupReply) => void;
  reject: (error: EmailMarkupError) => void;
}
interface MarkupOptions {
  spawn?: ((path: string) => Worker) | undefined;
  deadlineMs?: number | undefined;
}

/** One bounded CPU owner; no database, provider access or renderer-controlled entry. */
export class EmailMarkupService {
  private worker: Worker | null = null;
  private active: Pending | null = null;
  private readonly queue: Pending[] = [];
  private nextId = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private readonly retiring = new Set<Promise<unknown>>();

  constructor(
    private readonly workerPath: string,
    private readonly options: MarkupOptions = {},
  ) {}

  async render(draftId: string, revision: number, markdown: string): Promise<EmailRenderResult> {
    const reply = await this.request({ id: ++this.nextId, kind: 'render', draftId, revision, markdown });
    if (reply.kind !== 'render') throw new EmailMarkupError('markup-unavailable');
    return reply.result;
  }

  async import(html: string): Promise<EmailImportResult> {
    const reply = await this.request({ id: ++this.nextId, kind: 'import', html });
    if (reply.kind !== 'import') throw new EmailMarkupError('markup-unavailable');
    return reply.result;
  }

  /** The comparison form of a body (`emailHtmlShape`), made off the main thread. */
  async shape(html: string): Promise<string> {
    const reply = await this.request({ id: ++this.nextId, kind: 'shape', html });
    if (reply.kind !== 'shape') throw new EmailMarkupError('markup-unavailable');
    return reply.shape;
  }

  async prepareReplyQuote(markdown: string): Promise<EmailReplyQuoteResult> {
    const reply = await this.request({ id: ++this.nextId, kind: 'prepare-reply-quote', markdown });
    if (reply.kind !== 'prepare-reply-quote') throw new EmailMarkupError('markup-unavailable');
    return reply.result;
  }

  async dispose(): Promise<void> {
    this.stopped = true;
    this.fail(new EmailMarkupError('markup-stopped'));
    await Promise.allSettled([...this.retiring]);
  }

  private request(job: EmailMarkupJob): Promise<EmailMarkupReply> {
    if (this.stopped) return Promise.reject(new EmailMarkupError('markup-stopped'));
    if (!markupJobSchema.safeParse(job).success) return Promise.reject(new EmailMarkupError('markup-invalid-input'));
    if (job.kind === 'render') {
      const active = this.active?.job;
      const newerActive =
        active?.kind === 'render' && active.draftId === job.draftId && active.revision >= job.revision;
      const newerQueued = this.queue.some(
        ({ job: queued }) =>
          queued.kind === 'render' && queued.draftId === job.draftId && queued.revision >= job.revision,
      );
      if (newerActive || newerQueued) return Promise.reject(new EmailMarkupError('markup-superseded'));
    }
    return new Promise((resolve, reject) => {
      if (job.kind === 'render') {
        for (let i = this.queue.length - 1; i >= 0; i--) {
          const queued = this.queue[i]!;
          if (queued.job.kind === 'render' && queued.job.draftId === job.draftId) {
            this.queue.splice(i, 1);
            queued.reject(new EmailMarkupError('markup-superseded'));
          }
        }
      }
      if (this.queue.length >= 32) {
        reject(new EmailMarkupError('markup-unavailable'));
        return;
      }
      this.queue.push({ job, resolve, reject });
      this.pump();
    });
  }

  private pump(): void {
    if (this.stopped || this.active || !this.queue.length) return;
    this.active = this.queue.shift()!;
    try {
      if (!this.worker) {
        const worker = (this.options.spawn ?? ((path: string) => new Worker(path)))(this.workerPath);
        this.worker = worker;
        worker.on('message', (value: unknown) => this.received(worker, value));
        worker.on('error', () => {
          if (this.worker === worker) this.fail(new EmailMarkupError('markup-unavailable'));
        });
        worker.on('exit', () => {
          if (this.worker === worker) this.fail(new EmailMarkupError('markup-unavailable'));
        });
      }
      this.timer = setTimeout(
        () => this.fail(new EmailMarkupError('markup-unavailable')),
        this.options.deadlineMs ?? 30_000,
      );
      this.worker.postMessage(this.active.job);
    } catch {
      this.fail(new EmailMarkupError('markup-unavailable'));
    }
  }

  private received(worker: Worker, value: unknown): void {
    if (this.worker !== worker || !this.active) return;
    const parsed = markupReplySchema.safeParse(value);
    if (!parsed.success || parsed.data.id !== this.active.job.id || parsed.data.kind !== this.active.job.kind) {
      this.fail(new EmailMarkupError('markup-unavailable'));
      return;
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const active = this.active;
    this.active = null;
    active.resolve(parsed.data);
    this.pump();
  }

  private fail(error: EmailMarkupError): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.active?.reject(error);
    this.active = null;
    for (const pending of this.queue.splice(0)) pending.reject(error);
    const worker = this.worker;
    this.worker = null;
    if (worker) {
      const done = worker.terminate().catch(() => undefined);
      this.retiring.add(done);
      void done.then(() => this.retiring.delete(done));
    }
  }
}
