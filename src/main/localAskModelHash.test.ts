import { afterEach, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hashFileInWorker } from './localAskModelHash';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function file(bytes: Buffer): string {
  const dir = mkdtempSync(join(tmpdir(), 'brief-hash-'));
  dirs.push(dir);
  const path = join(dir, 'model.gguf');
  writeFileSync(path, bytes);
  return path;
}

// Value: protects=ask-backends "Brief manages the local model" (quit and backend change never wait out a 7 GB hash);
// fails_when=an aborted hash keeps running or resolves a digest; seam=hashFileInWorker's signal
it('hashes on a worker, and an abort rejects with hash-aborted instead of a digest', async () => {
  const bytes = Buffer.alloc(3 * 1024 * 1024, 7);
  const path = file(bytes);
  expect(await hashFileInWorker(path)).toBe(createHash('sha256').update(bytes).digest('hex'));

  const before = new AbortController();
  before.abort();
  await expect(hashFileInWorker(path, undefined, before.signal)).rejects.toThrow('hash-aborted');

  const during = new AbortController();
  const hashing = hashFileInWorker(path, undefined, during.signal);
  during.abort();
  await expect(hashing).rejects.toThrow('hash-aborted');
});
