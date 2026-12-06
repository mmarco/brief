/**
 * sha256 of a large file on a `worker_threads` worker (self-contained-mac-install D5): the 7.2 GB local model is hashed
 * without blocking main's event loop. The worker's source is inline (`eval`), so it needs no separate bundle entry; it
 * only reads the file it is given and reports progress and the digest.
 */
import { Worker } from 'node:worker_threads';

const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const hash = createHash('sha256');
let done = 0;
let reported = 0;
const stream = createReadStream(workerData.path, { highWaterMark: 4 * 1024 * 1024 });
stream.on('data', (chunk) => {
  hash.update(chunk);
  done += chunk.length;
  if (done - reported >= workerData.reportEvery) {
    reported = done;
    parentPort.postMessage({ kind: 'progress', done });
  }
});
stream.on('error', (error) => parentPort.postMessage({ kind: 'error', message: error.message }));
stream.on('end', () => parentPort.postMessage({ kind: 'digest', digest: hash.digest('hex'), done }));
`;

type WorkerMessage =
  | { kind: 'progress'; done: number }
  | { kind: 'error'; message: string }
  | { kind: 'digest'; digest: string; done: number };

/**
 * The file's lowercase hex sha256; `onProgress` receives bytes hashed so far (about every 64 MB, and at the end).
 * Aborting `signal` terminates the worker and rejects with `hash-aborted`.
 */
export function hashFileInWorker(
  path: string,
  onProgress?: (done: number) => void,
  signal?: AbortSignal,
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('hash-aborted'));
      return;
    }
    const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { path, reportEvery: 64 * 1024 * 1024 } });
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      fn();
      void worker.terminate();
    };
    worker.on('message', (message: WorkerMessage) => {
      if (message.kind === 'progress') onProgress?.(message.done);
      else if (message.kind === 'error') finish(() => reject(new Error(`hash-failed: ${message.message}`)));
      else
        finish(() => {
          onProgress?.(message.done);
          resolve(message.digest);
        });
    });
    worker.on('error', (error) => finish(() => reject(error)));
    worker.on('exit', (code) => finish(() => reject(new Error(`hash-worker-exited-${code}`))));
    signal?.addEventListener('abort', () => finish(() => reject(new Error('hash-aborted'))), { once: true });
  });
}
