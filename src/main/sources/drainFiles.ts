/**
 * The one file drain (design.md Decision 7, task 12.2): Gmail downloads, Apple
 * Mail downloads and body hydration, and iMessage copies all run one file job
 * per worker request, repeatedly, while the queue keeps moving. At most one
 * drain per run-slot key: a second request joins the running one. Quit,
 * Cancel and Disconnect abort it through its slot.
 */
import { describeSyncError, safeSyncError } from '../sourceSyncErrors.js';
import type { SourceContext } from './context.js';

export interface DrainOptions {
  /** The run slot this drain holds (`gmail:files`, `apple-mail:files`, `imessage:files`). */
  key: string;
  /** Log prefix. */
  label: string;
  /** What is left to do, as a comparable string; '' when nothing is. */
  remaining(): string;
  /** One file job in the worker. */
  batch(signal: AbortSignal): Promise<void>;
  /** Checked before each batch; false ends the drain quietly (the credential went away). */
  ready?(): boolean;
  /** Run one batch even when nothing is queued (iMessage re-checks unavailable originals in each). */
  atLeastOnce?: boolean;
  /**
   * Whether one failed file leaves the rest of the queue to drain. A revoked
   * credential or a lost permission fails every later file too, so those end
   * it either way.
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
    for (let first = true; ; first = false) {
      if (!ctx.db || abort.signal.aborted) return;
      const before = o.remaining();
      if (before === '' && !(first && o.atLeastOnce)) return;
      if (o.ready && !o.ready()) return;
      try {
        await o.batch(abort.signal);
      } catch (error) {
        const safe = safeSyncError(error);
        if (
          !o.tolerateFailures ||
          abort.signal.aborted ||
          safe.category === 'credential' ||
          safe.category === 'permission'
        )
          throw error;
        console.warn(`[${o.label}] file batch failed`, describeSyncError(error));
      }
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
