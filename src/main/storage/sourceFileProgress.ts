import { stat as statFile } from 'node:fs/promises';
import { runActivityReporter } from '../../shared/node/runActivity.js';

export interface SourceFileProgressOptions {
  idleMs?: number;
  pollMs?: number;
  maxBytes?: number;
  now?: () => number;
  /** Test seams: the size probe and the poll timer. */
  stat?: (path: string) => Promise<{ size: number }>;
  every?: (poll: () => void, ms: number) => () => void;
}

const everyInterval = (poll: () => void, ms: number): (() => void) => {
  const timer = setInterval(poll, ms);
  return () => clearInterval(timer);
};

/**
 * Cancels a stalled transfer or automatic output that reaches its size limit.
 * While the transfer is inside its own idle budget
 * (`idleMs`), the source run it belongs to (src/shared/node/runActivity.ts)
 * counts as moving on every poll, so this rule, not the backfill progress
 * deadline, decides when a transfer is stuck: a helper that writes its file
 * only when complete (WhatsApp's page download, bounded by its own 30-minute
 * timeout) is never ended early by the 10-minute run deadline.
 */
export function watchSourceFileProgress(
  path: string,
  abort: AbortController,
  options: SourceFileProgressOptions = {},
): () => void {
  const now = options.now ?? Date.now;
  const stat = options.stat ?? statFile;
  const idleMs = options.idleMs ?? 5 * 60_000;
  const report = runActivityReporter();
  let lastGrowth = now(),
    bytes = 0,
    checking = false;
  return (options.every ?? everyInterval)(() => {
    if (checking || abort.signal.aborted) return;
    if (now() - lastGrowth < idleMs) report();
    checking = true;
    void stat(path)
      .then(
        (info) => {
          if (options.maxBytes !== undefined && info.size >= options.maxBytes) {
            abort.abort(Object.assign(new Error('attachment-auto-size-limit'), { code: 'attachment-auto-size-limit' }));
            return;
          }
          if (info.size > bytes) {
            bytes = info.size;
            lastGrowth = now();
          } else if (now() - lastGrowth >= idleMs)
            abort.abort(Object.assign(new Error('download-stalled'), { code: 'download-stalled' }));
        },
        (error) => {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
            abort.abort(
              Object.assign(new Error('download-progress-unavailable'), { code: 'download-progress-unavailable' }),
            );
          else if (now() - lastGrowth >= idleMs)
            abort.abort(Object.assign(new Error('download-stalled'), { code: 'download-stalled' }));
        },
      )
      .finally(() => {
        checking = false;
      });
  }, options.pollMs ?? 1_000);
}
