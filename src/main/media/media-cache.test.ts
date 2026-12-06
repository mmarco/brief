import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtemp, writeFile, rm, lstat, mkdir, symlink, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { MediaCache, previewCacheKey, type PreviewCacheEntry } from './media-cache';
let root: string,
  current = true;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'brief-preview-cache-'));
  current = true;
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
async function put(cache: MediaCache, name: string, recordId = 'record') {
  const reservation = await cache.reserve({ source: 'gmail', account: 'account' }, 16);
  try {
    const output = join(reservation.directory, 'output');
    await writeFile(output, 'preview');
    const info = await lstat(output);
    const entry: PreviewCacheEntry = {
      key: previewCacheKey(name),
      source: 'gmail',
      account: 'account',
      recordId,
      fileId: 'f'.repeat(64),
      fingerprint: 'version',
      originalDigest: 'a'.repeat(64),
      outputDigest: createHash('sha256').update('preview').digest('hex'),
      identity: { size: info.size, device: info.dev, inode: info.ino, mtimeMs: info.mtimeMs },
      mimeType: 'image/png',
      pages: 1,
      page: 0,
      limited: false,
      lastUsed: Date.now(),
      policyVersion: 'test',
      representation: 'page:0',
    };
    return await cache.publish(output, entry);
  } finally {
    await reservation.cleanup();
  }
}
it('reuses completed verified bytes, rejects corruption and keeps its cache independent from authority', async () => {
  const cache = new MediaCache(root, () => current),
    entry = await put(cache, 'first');
  expect(await cache.get(entry.key)).toMatchObject({ originalDigest: 'a'.repeat(64) });
  await writeFile(join(root, 'gmail', cache.relative(entry)), 'changed');
  expect(await cache.get(entry.key)).toBeNull();
  const next = await put(cache, 'next');
  current = false;
  expect(await cache.get(next.key)).toBeNull();
});
it('includes reservations in the budget and skips pinned entries during LRU eviction', async () => {
  const cache = new MediaCache(root, () => current, 24),
    entry = await put(cache, 'pinned'),
    unpin = cache.pin(entry.key);
  const held = await cache.reserve({ source: 'gmail', account: 'account' }, 16);
  await expect(cache.reserve({ source: 'gmail', account: 'account' }, 2)).rejects.toThrow('preview-space-limit');
  await held.cleanup();
  unpin();
  const large = await cache.reserve({ source: 'gmail', account: 'account' }, 24);
  expect(await cache.get(entry.key)).toBeNull();
  await large.cleanup();
});
it('removes interrupted staging and stale ownership before exposing cache entries', async () => {
  const cache = new MediaCache(root, () => current),
    entry = await put(cache, 'existing');
  await mkdir(join(root, 'gmail/account/staging/interrupted'), { recursive: true });
  await writeFile(join(root, 'gmail/account/staging/interrupted/output'), 'partial');
  await writeFile(join(root, 'gmail/account/complete', entry.key + '.json.pending'), 'partial metadata');
  current = false;
  const restarted = new MediaCache(root, () => current);
  await restarted.init();
  expect(await restarted.get(entry.key)).toBeNull();
  expect(await readdir(join(root, 'gmail/account/complete'))).toEqual([]);
  await expect(lstat(join(root, 'gmail/account/staging'))).rejects.toMatchObject({ code: 'ENOENT' });
});
it('does not publish after deletion and does not recreate the removed account partition', async () => {
  const cache = new MediaCache(root, () => current),
    entry = await put(cache, 'old');
  const job = await cache.reserve({ source: 'gmail', account: 'account' }, 16);
  await writeFile(join(job.directory, 'output'), 'preview');
  current = false;
  await cache.deleteAccount('gmail', 'account');
  await expect(cache.publish(join(job.directory, 'output'), entry)).rejects.toThrow('preview-cancelled');
  await job.cleanup();
  await expect(lstat(join(root, 'gmail/account'))).rejects.toMatchObject({ code: 'ENOENT' });
});
it('refuses symlink escapes for cache partitions and original-version cache keys differ', async () => {
  const outside = await mkdtemp(join(tmpdir(), 'brief-owned-cache-outside-'));
  try {
    await mkdir(join(root, 'gmail'));
    await symlink(outside, join(root, 'gmail/account'), process.platform === 'win32' ? 'junction' : 'dir');
    await expect(new MediaCache(root, () => true).init()).rejects.toThrow();
    expect(await readdir(outside)).toEqual([]);
    expect(previewCacheKey(['digest', 'decoder-r1', 0])).not.toBe(previewCacheKey(['digest', 'decoder-r2', 0]));
    expect(previewCacheKey(['digest', 'decoder-r1', 0])).not.toBe(previewCacheKey(['replacement', 'decoder-r1', 0]));
  } finally {
    await rm(outside, { recursive: true, force: true });
  }
});
it('startup excludes corrupt artifacts from admission and disk accounting', async () => {
  const cache = new MediaCache(root, () => true),
    entry = await put(cache, 'corrupt-on-restart');
  await writeFile(join(root, 'gmail', cache.relative(entry)), 'corrupt');
  const restarted = new MediaCache(root, () => true, 16);
  await restarted.init();
  expect(await restarted.get(entry.key)).toBeNull();
  const reservation = await restarted.reserve({ source: 'gmail', account: 'account' }, 16);
  await reservation.cleanup();
});
it('serves every content media source with private copies, Slack included, and refuses any other', async () => {
  // A missing source here once failed every Slack delete Disconnect (deleteAccount threw preview-cache-invalid).
  const cache = new MediaCache(root, () => true);
  const job = await cache.reserve({ source: 'slack', account: 'account' }, 16);
  await job.cleanup();
  await cache.deleteAccount('slack', 'account');
  await expect(lstat(join(root, 'slack/account'))).rejects.toMatchObject({ code: 'ENOENT' });
  await cache.deleteAccount('slack', 'never-reserved');
  for (const source of ['obsidian', 'google-drive', 'unknown'])
    await expect(cache.deleteAccount(source, 'account')).rejects.toThrow('preview-cache-invalid');
  await expect(cache.reserve({ source: 'unknown', account: 'account' }, 16)).rejects.toThrow('preview-cache-invalid');
});

it('removes only a purged record’s outputs, even pinned ones, and refuses its late publication', async () => {
  const purged = new Set<string>();
  const cache = new MediaCache(root, (entry) => !purged.has(entry.recordId)),
    gone = await put(cache, 'purged-page', 'purged'),
    kept = await put(cache, 'kept-page', 'kept');
  cache.pin(gone.key);
  const job = await cache.reserve({ source: 'gmail', account: 'account' }, 16);
  await writeFile(join(job.directory, 'output'), 'preview');
  purged.add('purged');
  expect(await cache.deleteRecord('gmail', 'account', 'purged')).toBe(1);
  const late = { ...gone, key: previewCacheKey('late-page') };
  await expect(cache.publish(join(job.directory, 'output'), late)).rejects.toThrow('preview-cancelled');
  await job.cleanup();
  const ownedFilesAfterCompletedCleanup = (await readdir(join(root, 'gmail/account/complete'))).filter(
    (name) => name.startsWith(gone.key) || name.startsWith(late.key),
  );
  expect(ownedFilesAfterCompletedCleanup).toEqual([]);
  expect(await cache.get(kept.key)).toMatchObject({ recordId: 'kept' });
  // A restart drops whatever a crash left of the purged record (stale ownership) and every staging folder.
  await mkdir(join(root, 'gmail/account/staging/job-orphan'), { recursive: true });
  const restarted = new MediaCache(root, (entry) => !purged.has(entry.recordId));
  await restarted.init();
  await expect(lstat(join(root, 'gmail/account/staging'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await restarted.deleteRecord('gmail', 'account', 'purged')).toBe(0);
  expect(await restarted.get(kept.key)).toMatchObject({ recordId: 'kept' });
});
