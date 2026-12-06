/** The original view's grants, cache and responses (native-email-rendering D3, D8) on an owned temporary profile. */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Db } from '../../db/index';
import { openAt } from '../../db/testing/openAt';
import { cachedImage } from '../../db/email-original/emailOriginal';
import { createEmailImages, emailImageUrlHash, EMAIL_IMAGES_PER_EMAIL, type EmailImages } from './emailImages';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
let dir: string, db: Db, images: EmailImages;
let calls: string[];
let gate: Promise<void> | null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-email-images-'));
  db = openAt(join(dir, 'brief.db'), 89);
  db.prepare("INSERT INTO source_accounts(id,source,account_key,label) VALUES('a','gmail','k','k')").run();
  for (const id of ['r1', 'r2'])
    db.prepare(
      "INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state) VALUES(?,'a',?,'gmail',1,'i',2,'p','live')",
    ).run(id, id);
  calls = [];
  gate = null;
  images = createEmailImages({
    root: join(dir, 'email-images'),
    filesRoot: join(dir, 'source-files'),
    db: () => db,
    fetch: async (url, init) => {
      calls.push(url);
      if (gate) await gate;
      if (init.signal?.aborted) throw new Error('aborted');
      return new Response(PNG, { status: 200 });
    },
    now: () => 1000,
  });
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const get = (url: string) => images.respond(new Request(url));

it('serves a valid grant, downloads once and caches the image', async () => {
  const g = images.begin(7, 'r1', 'gmail', []);
  const slot = g.remoteSlot('https://cdn.example/logo.png');
  expect(g.remoteSlot('https://cdn.example/logo.png')).toBe(slot);
  expect(images.allowed(7, slot)).toBe(true);
  const res = await get(slot);
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('image/png');
  await new Promise((r) => setTimeout(r, 10));
  const hash = emailImageUrlHash('https://cdn.example/logo.png');
  expect(cachedImage(db, hash)).toEqual({ relativePath: `${hash.slice(0, 2)}/${hash}`, contentType: 'image/png' });
  expect((await get(slot)).status).toBe(200);
  expect(calls).toEqual(['https://cdn.example/logo.png']);
  expect(g.urlHashes()).toEqual([hash]);
});

it('refuses released, forged and other-window grants', async () => {
  const g = images.begin(7, 'r1', 'gmail', []);
  const slot = g.remoteSlot('https://cdn.example/a.png');
  expect(images.allowed(8, slot)).toBe(false);
  expect((await get(slot.replace(g.grant, 'f'.repeat(64)))).status).toBe(403);
  images.release(8, g.grant);
  expect(images.allowed(7, slot)).toBe(true);
  images.release(7, g.grant);
  expect(images.allowed(7, slot)).toBe(false);
  expect((await get(slot)).status).toBe(403);
});

it('serves an inline slot from held attachment bytes and refuses a path outside the source files', async () => {
  mkdirSync(join(dir, 'source-files', 'gmail', 'acct'), { recursive: true });
  writeFileSync(join(dir, 'source-files', 'gmail', 'acct', 'logo.png'), PNG);
  const g = images.begin(7, 'r1', 'gmail', [
    { contentId: 'logo@x', attachmentId: 'a1', mimeType: 'image/png', relativePath: 'acct/logo.png' },
    { contentId: 'pdf@x', attachmentId: 'a2', mimeType: 'application/pdf', relativePath: 'acct/doc.pdf' },
    { contentId: 'escape@x', attachmentId: 'a3', mimeType: 'image/png', relativePath: '../../brief.db' },
    { contentId: 'pending@x', attachmentId: 'a4', mimeType: 'image/png', relativePath: null },
  ]);
  const slot = g.inlineSlot('logo@x')!;
  expect((await get(slot)).status).toBe(200);
  expect(g.inlineSlot('pdf@x')).toBeNull();
  expect(g.inlineSlot('escape@x')).toBeNull();
  expect(g.inlineSlot('pending@x')).toBeNull();
  expect(calls).toEqual([]);
});

it('limits an email to EMAIL_IMAGES_PER_EMAIL remote images', () => {
  const g = images.begin(7, 'r1', 'gmail', []);
  for (let i = 0; i < EMAIL_IMAGES_PER_EMAIL; i++)
    expect(g.remoteSlot(`https://cdn.example/${i}.png`)).toMatch(/^brief-email-image:/);
  expect(g.remoteSlot('https://cdn.example/over.png')).toBe('data:,');
});

it('a released grant aborts its download, unless another open reader waits for it', async () => {
  let open!: () => void;
  gate = new Promise((r) => (open = r));
  const a = images.begin(7, 'r1', 'gmail', []);
  const b = images.begin(7, 'r2', 'gmail', []);
  const url = 'https://cdn.example/shared.png';
  const first = get(a.remoteSlot(url));
  const second = get(b.remoteSlot(url));
  await new Promise((r) => setTimeout(r, 5));
  images.release(7, a.grant);
  open();
  expect((await first).status).toBe(404);
  expect((await second).status).toBe(200);

  gate = new Promise((r) => (open = r));
  const c = images.begin(7, 'r1', 'gmail', []);
  const alone = get(c.remoteSlot('https://cdn.example/alone.png'));
  await new Promise((r) => setTimeout(r, 5));
  images.release(7, c.grant);
  open();
  expect((await alone).status).toBe(404);
  await new Promise((r) => setTimeout(r, 10));
  expect(cachedImage(db, emailImageUrlHash('https://cdn.example/alone.png'))).toBeNull();
});

it('a late download for a forgotten record writes no cache row, and orphans and staging are removed', async () => {
  let open!: () => void;
  gate = new Promise((r) => (open = r));
  const g = images.begin(7, 'r1', 'gmail', []);
  const pending = get(g.remoteSlot('https://cdn.example/late.png'));
  await new Promise((r) => setTimeout(r, 5));
  db.prepare("UPDATE source_records SET state='deleted' WHERE id='r1'").run();
  open();
  await pending;
  await new Promise((r) => setTimeout(r, 10));
  const hash = emailImageUrlHash('https://cdn.example/late.png');
  expect(cachedImage(db, hash)).toBeNull();
  expect(existsSync(join(dir, 'email-images', hash.slice(0, 2), hash))).toBe(true);
  mkdirSync(join(dir, 'email-images', '.staging'), { recursive: true });
  writeFileSync(join(dir, 'email-images', '.staging', 'x'), 'partial');
  images.cleanupStaging();
  images.removeOrphans();
  expect(existsSync(join(dir, 'email-images', '.staging'))).toBe(false);
  expect(readdirSync(join(dir, 'email-images', hash.slice(0, 2)))).toEqual([]);
});

it('removeFiles deletes the expired files only, and refuses a path outside the cache', async () => {
  const g = images.begin(7, 'r1', 'gmail', []);
  await get(g.remoteSlot('https://cdn.example/expired.png'));
  await get(g.remoteSlot('https://cdn.example/kept.png'));
  await new Promise((r) => setTimeout(r, 10));
  const expired = emailImageUrlHash('https://cdn.example/expired.png');
  const kept = emailImageUrlHash('https://cdn.example/kept.png');
  writeFileSync(join(dir, 'outside.txt'), 'keep me');
  images.removeFiles([`${expired.slice(0, 2)}/${expired}`, '../outside.txt']);
  expect(existsSync(join(dir, 'email-images', expired.slice(0, 2), expired))).toBe(false);
  expect(existsSync(join(dir, 'email-images', kept.slice(0, 2), kept))).toBe(true);
  expect(existsSync(join(dir, 'outside.txt'))).toBe(true);
});
