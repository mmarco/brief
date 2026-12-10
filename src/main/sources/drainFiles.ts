/**
 * The one file drain (design.md Decision 7, task 12.2): Gmail downloads, Apple
 * Mail downloads and body hydration, and iMessage copies all run one file job
 * per worker request, repeatedly, while the queue keeps moving. At most one
 * drain per run-slot key: a second request joins the running one. Quit,
 * Cancel and Disconnect abort it through its slot.
 *
 * A failure of 1 file does not stop a tolerant drain: the file's queue puts it
 * behind the waiting files (make-source-imports-resilient D9). A failure of
 * the account or the source stops it, and so do 5 file failures in a row with
 * a transport code (D2).
 */
import { failureScope, itemFault, outageCode } from '../../shared/web/sourceFailureCodes.js';
import { describeSyncError, safeSyncError } from '../sourceSyncErrors.js';
import { SourceOutageError } from '../../source/itemErrors.js';
import type { SourceContext } from './context.js';

/** This many file failures in a row with a transport code stop the drain as an outage (make-source-imports-resilient D2). */
export const DRAIN_OUTAGE_RUN = 5;

/** What 1 batch did to its file, when the batch knows it. */
export interface DrainBatchResult {
  /** The item code that the batch's file failed with (the job is recorded failed, and its queue tries it later). */
  failedCode?: string;
}

/** The state of 1 file job that `fileBatch` compares before and after a batch. */
export interface FileJobTry {
  attempts: number;
  error_code: string | null;
}

/**
 * Runs 1 batch of 1 file and tells the drain the item code that the file failed with. `next` reads the job that the
 * batch takes, and `tryOf` reads that job before and after the batch: a new try that ended with an item code is the
 * file's own failure (make-source-imports-resilient D9).
 */
export async function fileBatch(
  read: { next(): string | undefined; tryOf(id: string): FileJobTry | undefined },
  run: () => Promise<unknown>,
): Promise<DrainBatchResult> {
  const id = read.next();
  const before = id === undefined ? undefined : read.tryOf(id);
  await run();
  if (id === undefined || before === undefined) return {};
  const after = read.tryOf(id);
  if (!after || after.attempts <= before.attempts || after.error_code === null) return {};
  return failureScope(after.error_code) === 'item' ? { failedCode: after.error_code } : {};
}

export interface DrainOptions {
  /** The run slot this drain holds (`gmail:files`, `apple-mail:files`, `imessage:files`). */
  key: string;
  /** Log prefix. */
  label: string;
  /** What is left to do, as a comparable string; '' when nothing is. */
  remaining(): string;
  /** One file job in the worker. It can give the item code that its file failed with (`fileBatch`). */
  batch(signal: AbortSignal): Promise<DrainBatchResult | void>;
  /** Checked before each batch; false ends the drain quietly (the credential went away). */
  ready?(): boolean;
  /** Run one batch even when nothing is queued (iMessage re-checks unavailable originals in each). */
  atLeastOnce?: boolean;
  /**
   * Whether a batch that failed for a reason of 1 file (an item code, make-source-imports-resilient D9) leaves the
   * rest of the queue to drain. A failure of the account or the source (a revoked credential, a page that does not
   * answer, an unknown error) ends it either way, and so do 5 transport failures in a row.
   */
  tolerateFailures: boolean;
  /** A failure that ends the drain is logged (unless the drain was aborted) and the drain resolves, instead of rejecting. */
  settleQuietly?: boolean;
}

export function drainFiles(ctx: SourceContext, o: DrainOptions): Promise<void> {
  {
    const joined = ctx.runs.running<void>(o.key);
    if (joined) return joined;
  }
  const abort = new AbortController();
  ctx.runs.hold(o.key, abort);
  const drain = async (): Promise<void> => {
    /** File failures in a row with a transport code (make-source-imports-resilient D2, D9). */
    let transportRun = 0;
    const fileFailed = (code: string | undefined): void => {
      if (code === undefined || itemFault(code) !== 'transport') {
        transportRun = 0;
        return;
      }
      if (++transportRun < DRAIN_OUTAGE_RUN) return;
      // The source itself does not answer: stop the pass, as the item guard of a run does.
      const outage = outageCode(code);
      throw outage ? new SourceOutageError(outage) : Object.assign(new Error(code), { code });
    };
    for (let first = true; ; first = false) {
      if (!ctx.db || abort.signal.aborted) return;
      const before = o.remaining();
      if (before === '' && !(first && o.atLeastOnce)) return;
      if (o.ready && !o.ready()) return;
      let failedCode: string | undefined;
      try {
        const result = await o.batch(abort.signal);
        failedCode = result ? result.failedCode : undefined;
      } catch (error) {
        const safe = safeSyncError(error);
        if (
          !o.tolerateFailures ||
          abort.signal.aborted ||
          safe.scope !== 'item' ||
          safe.category === 'credential' ||
          safe.category === 'permission'
        )
          throw error;
        console.warn(`[${o.label}] file batch failed`, describeSyncError(error));
        failedCode = safe.code;
      }
      fileFailed(failedCode);
      // Only a pass that moved nothing stops a drain with work left.
      if (o.remaining() === before) return;
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  };
  const run = o.settleQuietly
    ? drain().catch((error: unknown) => {
        if (!abort.signal.aborted) console.error(`[${o.label}] file drain stopped:`, describeSyncError(error));
      })
    : drain();
  void ctx.runs.track(o.key, run); // track returns run itself, returned below
  const settled = (): void => {
    ctx.runs.drop(o.key, abort);
  };
  void run.then(settled, settled);
  return run;
}
