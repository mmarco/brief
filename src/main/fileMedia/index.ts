import { createHash } from 'node:crypto';
import { closeSync, createReadStream, createWriteStream, existsSync, openSync, readSync, statSync } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { utilityProcess } from 'electron';

export const VISION_RECIPE = 'nomic-embed-vision-v1.5-onnx-53b4287e-clip-77436fcc';
const HASH = '53b4287e459193019bed6e094014344d4f3c892bd22b7159bf398d71eb82d750';
const MODEL_URL =
  'https://huggingface.co/nomic-ai/nomic-embed-vision-v1.5/resolve/8efd7edd1125c168239d1faca449c4044057a6c7/onnx/model.onnx';
let directory: string | null = null;
let verified: { path: string; mtimeMs: number; size: number } | null = null;
export function setVisionDirectory(path: string): void {
  directory = path;
  verified = null;
}
function modelPath(): string {
  if (!directory) throw Error('vision-directory-unset');
  return join(directory, `${VISION_RECIPE}.onnx`);
}
export function visionInstalled(): boolean {
  if (!directory) return false;
  const path = modelPath();
  if (!existsSync(path)) return false;
  const info = statSync(path);
  if (info.size !== 374487555) return false;
  if (verified?.path === path && verified.mtimeMs === info.mtimeMs && verified.size === info.size) return true;
  const hash = createHash('sha256');
  const fd = openSync(path, 'r');
  const chunk = Buffer.allocUnsafe(1024 * 1024);
  try {
    for (;;) {
      const count = readSync(fd, chunk, 0, chunk.length, null);
      if (count === 0) break;
      hash.update(chunk.subarray(0, count));
    }
  } finally {
    closeSync(fd);
  }
  if (hash.digest('hex') !== HASH) return false;
  verified = { path, mtimeMs: info.mtimeMs, size: info.size };
  return true;
}
export async function downloadVision(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (!directory) throw Error('vision-directory-unset');
  if (visionInstalled()) return;
  const response = await fetch(MODEL_URL, { signal });
  if (!response.ok || !response.body) throw Error('vision-download-failed');
  await mkdir(directory, { recursive: true });
  const part = `${modelPath()}.part`;
  try {
    await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), createWriteStream(part), {
      signal,
    });
    if ((await stat(part)).size !== 374487555) throw Error('vision-size-mismatch');
    const digest = createHash('sha256');
    for await (const chunk of createReadStream(part)) digest.update(chunk);
    if (digest.digest('hex') !== HASH) throw Error('vision-hash-mismatch');
    await rename(part, modelPath());
    verified = null;
  } finally {
    await rm(part, { force: true });
  }
}

type Result = { pageCount: number; nativeText: string; jpeg: Uint8Array };

// Native canvas faults terminate the entire host, including its worker threads.
// Keep PDF rendering in a disposable process and retain text sent before rendering.
function runPdf(bytes: Uint8Array, page: number, signal: AbortSignal): Promise<Result> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = utilityProcess.fork(fileURLToPath(new URL('./file-media-worker.js', import.meta.url)), [], {
      serviceName: 'Brief PDF indexing',
      env: Object.fromEntries(
        Object.entries(process.env).filter(([k]) => /^(systemroot|temp|tmp|tmpdir|path|windir)$/i.test(k)),
      ) as Record<string, string>,
    });
    let partial: Omit<Result, 'jpeg'> | undefined;
    let done = false;
    const finish = (value?: Result, error?: unknown) => {
      if (done) return;
      done = true;
      signal.removeEventListener('abort', abort);
      child.kill();
      if (value) resolve(value);
      else reject(error ?? Error('file-media-worker-exited'));
    };
    const abort = () => finish(undefined, signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    child.on('message', (reply: { partial?: Omit<Result, 'jpeg'>; value?: Result; error?: string }) => {
      if (done) return;
      if (reply.partial) {
        partial = reply.partial;
        try {
          child.postMessage('render');
        } catch {
          finish({ ...partial, jpeg: new Uint8Array() });
        }
      } else finish(reply.value, reply.error ? Error('file-media-failed') : undefined);
    });
    child.once('exit', () => finish(partial ? { ...partial, jpeg: new Uint8Array() } : undefined));
    try {
      child.postMessage({ bytes, page });
    } catch (error) {
      finish(undefined, error);
    }
  });
}
async function run<T>(task: string, bytes: Uint8Array, signal: AbortSignal, page?: number): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const worker = new Worker(new URL('./file-media-worker.js', import.meta.url), {
      workerData: { task, bytes, page, model: task === 'vision' ? modelPath() : '' },
    });
    const abort = () => {
      void worker.terminate();
      reject(signal.reason ?? Error('aborted'));
    };
    signal.addEventListener('abort', abort, { once: true });
    worker.once('message', (reply: { value?: T; error?: string }) => {
      signal.removeEventListener('abort', abort);
      void worker.terminate();
      if (reply.error) reject(Error(reply.error));
      else resolve(reply.value as T);
    });
    worker.once('error', (error) => {
      signal.removeEventListener('abort', abort);
      reject(error);
    });
    worker.once('exit', (code) => {
      if (code !== 0) reject(Error('file-media-worker-exited'));
    });
  });
}
export async function preparePage(bytes: Uint8Array, mime: string, page: number, signal: AbortSignal): Promise<Result> {
  if (!['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/tiff', 'image/gif'].includes(mime))
    throw Error('unsupported-media');
  if (!Number.isSafeInteger(page) || page < 1 || page > 100) throw Error('invalid-page');
  if (bytes.length > (mime === 'application/pdf' ? 256 : 100) * 1024 * 1024) throw Error('media-input-limit');
  return mime === 'application/pdf' ? runPdf(bytes, page, signal) : run<Result>('image', bytes, signal, page);
}
export async function localOcr(jpeg: Uint8Array, signal: AbortSignal): Promise<string> {
  return run<string>('ocr', jpeg, signal);
}
export async function embedImage(jpeg: Uint8Array, signal: AbortSignal): Promise<number[]> {
  if (!visionInstalled()) throw Error('vision-not-installed');
  return run<number[]>('vision', jpeg, signal);
}
