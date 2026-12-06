/** A scheduler owns this process for one job; cancellation waits for actual exit. */
import { UtilityClient, defaultFork, type ForkFn, type WorkerHandle } from './utility-client';
import type { MediaWork, MediaWorkerReply, MediaWorkerValue } from './media-worker-protocol';
export class MediaClient {
  private client: UtilityClient<MediaWorkerReply>;
  private retired: Promise<void> | null = null;
  private child: WorkerHandle | undefined;
  get pid(): number | undefined {
    return (this.child as { pid?: number } | undefined)?.pid;
  }
  constructor(workerPath: string, fork: ForkFn = defaultFork) {
    this.client = new UtilityClient({
      workerPath,
      serviceName: 'Brief media',
      label: 'media',
      fork: (path, options) => {
        const child = fork(path, options);
        this.child = child;
        child.on('exit', () => {
          if (this.child === child) this.child = undefined;
        });
        // Electron returns a handle before its child has spawned. kill() then
        // returns false and emits no exit, so cancellation must defer that kill
        // until spawn while UtilityClient continues waiting for the actual exit.
        const spawning = child as WorkerHandle & { pid?: number; once?(event: 'spawn', callback: () => void): void };
        return {
          on: ((event: 'message' | 'exit', callback: ((message: unknown) => void) | ((code: number) => void)) => {
            if (event === 'message') child.on(event, callback as (message: unknown) => void);
            else child.on(event, callback as (code: number) => void);
          }) as WorkerHandle['on'],
          postMessage: (message) => child.postMessage(message),
          // Pass the piped output through, so UtilityClient forwards (and drains) it.
          stdout: child.stdout,
          stderr: child.stderr,
          kill: () => {
            if ('pid' in spawning && !spawning.pid && spawning.once) {
              spawning.once('spawn', () => child.kill());
              return true;
            }
            return child.kill();
          },
        };
      },
      route: (reply) =>
        reply.type === 'result' ? { id: reply.id, value: reply.value } : { id: reply.id, error: Error(reply.code) },
    });
  }
  run<T extends MediaWorkerValue>(work: MediaWork, signal: AbortSignal, deadlineMs: number): Promise<T> {
    if (this.retired || signal.aborted) return Promise.reject(Error('preview-cancelled'));
    const stop = () => {
      void this.stop(Error(signal.aborted ? 'preview-cancelled' : 'preview-timeout'));
    };
    const timer = setTimeout(stop, deadlineMs);
    signal.addEventListener('abort', stop, { once: true });
    const request = this.client.request<T>((id) => ({ ...work, id }));
    return request.result.finally(async () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      if (this.retired) await this.retired;
    });
  }
  stop(reason = Error('preview-cancelled')): Promise<void> {
    return (this.retired ??= this.client.terminateAndSettle(reason));
  }
}
