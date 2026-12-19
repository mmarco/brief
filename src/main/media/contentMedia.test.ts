import { rmdir } from 'node:fs/promises';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, writeFile, rm, rename, symlink, open as fsOpen } from 'node:fs/promises';
import { join } from 'node:path';
import { createReadStream, type ReadStream } from 'node:fs';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openSourceFile } from '../storage/sourceFileSafety';
import * as fileSafety from '../storage/sourceFileSafety';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { open, type Db } from '../../db/index';
import { seedRecord } from '../../db/rag/testing';
import { ensureProjectionTarget, enqueueProjection } from '../../db/source/sourceProjection';
import { getSourceRecord } from '../../db/source/sourceRecords';
import { readContentMedia } from '../../db/contentMedia';
import { inProcessReader } from '../ipc/testing/reader';
import { createContentMedia, type ContentMedia, type MediaOwner } from './contentMedia';
import { mediaResponse } from './sourceMediaProtocol';
import { RETRIEVAL_REPOSITORIES } from '../../db/source/sourceRetrieval';
import { captureSourceVersion } from '../../db/source/sourceVersions';
import { retainSourceDeletedRecords } from '../../db/source/sourceRepositoryHelpers';
import { acceptRecordDeletion, previewRecordDeletion } from '../../db/source/sourceRecordPurge';
import type { PdfDocument } from './contentMedia';

let db: Db, root: string, media: ContentMedia, account: string, fileId: string, relative: string;
const owner: MediaOwner = { window: 1, frame: '1:1' };
const bytes = readFileSync(resolve('src/connectors/testing/media/photo.png'));
beforeEach(async () => {
  db = open(':memory:');
  root = await mkdtemp(join(tmpdir(), 'brief-media-unit-'));
  const r = seedRecord(db, 'gmail', 'photo', {
    edit: (p) => {
      if (p.source === 'gmail')
        p.attachments = [
          {
            partKey: 'image',
            attachmentId: 'provider',
            filename: '../photo.png',
            mimeType: 'image/png',
            disposition: 'attachment',
            contentId: null,
            size: bytes.length,
            bodyFormat: null,
            charset: null,
            inlineData: null,
          },
        ];
    },
  });
  account = r.account_id;
  fileId = (db.prepare('SELECT id FROM gmail_attachments WHERE record_id=?').get(r.id) as { id: string }).id;
  relative = account + '/original.png';
  await mkdir(join(root, account));
  await writeFile(join(root, relative), bytes);
  db.prepare(
    "UPDATE gmail_attachment_downloads SET state='downloaded',phase='ready',relative_path=?,byte_count=?,digest=? WHERE attachment_id=?",
  ).run(relative, bytes.length, createHash('sha256').update(bytes).digest('hex'), fileId);
  media = createContentMedia({ db: () => db, reader: () => inProcessReader(() => db), root: () => root });
});
afterEach(async () => {
  vi.restoreAllMocks();
  media.dispose();
  db.close();
  await rm(root, { recursive: true, force: true });
});
const manifest = () => media.prepare(owner, 'gmail:photo', () => true);
it('keeps a verified Knowledge image grant within its owner and aborts active reads on purge', async () => {
  let current = true;
  const openImage = async (signal: AbortSignal) => {
    const file = await fsOpen(join(root, relative), 'r');
    const stat = await file.stat();
    return {
      file,
      identity: { device: stat.dev, inode: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs },
      mimeType: 'image/png',
      signal,
    };
  };
  const first = media.grantKnowledgeImage('added-image', owner, () => current, openImage);
  expect(media.allowed(owner, first.url)).toBe(true);
  expect(media.allowed({ window: 2, frame: '2:1' }, first.url)).toBe(false);
  expect(Buffer.from(await (await mediaResponse(media, new Request(first.url))).arrayBuffer())).toEqual(bytes);
  current = false;
  expect(media.allowed(owner, first.url)).toBe(false);
  expect((await mediaResponse(media, new Request(first.url))).status).toBe(403);
  current = true;
  const second = media.grantKnowledgeImage('added-image', owner, () => current, openImage);
  media.release(owner, second.grantId);
  expect(media.allowed(owner, second.url)).toBe(false);
  const third = media.grantKnowledgeImage('added-image', owner, () => current, openImage);
  media.releaseWindow(owner.window);
  expect(media.allowed(owner, third.url)).toBe(false);
  const fourth = media.grantKnowledgeImage('added-image', owner, () => current, openImage);
  const opened = await media.open(fourth.url);
  expect(opened?.signal.aborted).toBe(false);
  media.revokeKnowledgeImage('added-image');
  expect(opened?.signal.aborted).toBe(true);
  expect(media.allowed(owner, fourth.url)).toBe(false);
  await opened?.file.close();
  await writeFile(join(root, relative), Buffer.alloc(8 * 1024 * 1024, 1));
  const fifth = media.grantKnowledgeImage('added-image', owner, () => current, openImage);
  const streaming = await mediaResponse(media, new Request(fifth.url));
  media.revokeKnowledgeImage('added-image');
  await expect(streaming.arrayBuffer()).rejects.toThrow('media-released');
});
it.each([
  '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>',
  '<!doctype html><html><body>Owned markup</body></html>',
])('refuses markup disguised as declared native media before granting a decoder URL', async (markup) => {
  const value = Buffer.from(markup);
  await writeFile(join(root, relative), value);
  db.prepare('UPDATE gmail_attachment_downloads SET byte_count=?,digest=? WHERE attachment_id=?').run(
    value.length,
    createHash('sha256').update(value).digest('hex'),
    fileId,
  );
  for (const mime of ['image/png', 'image/jpeg', 'video/mp4', 'audio/mp4']) {
    db.prepare('UPDATE gmail_attachments SET mime_type=? WHERE id=?').run(mime, fileId);
    const m = (await manifest())!;
    expect(m.attachments[0]).toMatchObject({ url: null, preview: 'unsupported', state: 'downloaded' });
    expect(media.allowed(owner, `brief-media://content/${m.grantId}/${fileId}`)).toBe(false);
    media.release(owner, m.grantId);
  }
  expect(await readFile(join(root, relative))).toEqual(value);
});
it.each(['personal', 'work', 'ambiguous'])(
  'grants retained %s copies with source permission failure and pending indexing',
  async (context) => {
    ensureProjectionTarget(db, 'rag', 'rag-v1');
    enqueueProjection(db, getSourceRecord(db, 'gmail:photo')!, 0);
    db.prepare("UPDATE gmail_messages SET context=? WHERE record_id='gmail:photo'").run(context);
    db.prepare("UPDATE source_connections SET enabled=0,phase='error' WHERE account_id=?").run(account);
    expect((db.prepare('SELECT count(*) n FROM source_projection_work').get() as { n: number }).n).toBeGreaterThan(0);
    expect((db.prepare('SELECT count(*) n FROM rag_documents').get() as { n: number }).n).toBe(0);
    const m = (await manifest())!;
    expect(m.attachments[0]!.state).toBe('downloaded');
    expect(m.attachments[0]!.url).toMatch(/^brief-media:/);
    expect(media.allowed(owner, m.attachments[0]!.url!)).toBe(true);
  },
);
it('isolates initial read grants while explicitly refreshing an already-held grant', async () => {
  const first = (await manifest())!,
    second = (await manifest())!;
  expect(second.grantId).not.toBe(first.grantId);
  media.release(owner, first.grantId);
  expect(media.allowed(owner, second.attachments[0]!.url!)).toBe(true);
  const refreshed = await media.prepare(owner, 'gmail:photo', () => true, second.grantId);
  expect(refreshed?.grantId).toBe(second.grantId);
  const foreign = await media.prepare({ window: 2, frame: '2:1' }, 'gmail:photo', () => true, second.grantId);
  expect(foreign?.grantId).not.toBe(second.grantId);
});
it('grants retained copies without exposing private paths, and refuses unrelated windows and guessed files', async () => {
  db.prepare('UPDATE source_connections SET enabled=0,generation=generation+1 WHERE account_id=?').run(account);
  const m = (await manifest())!;
  const url = m.attachments[0]!.url!;
  expect(m.attachments[0]!.filename).toBe('photo.png');
  expect(JSON.stringify(m)).not.toContain(root);
  expect(media.allowed(owner, url)).toBe(true);
  expect(media.allowed({ window: 2, frame: '1:1' }, url)).toBe(false);
  expect(media.allowed(owner, url.replace(fileId, 'f'.repeat(64)))).toBe(false);
  media.release({ window: 2, frame: '1:1' }, m.grantId);
  expect(media.allowed(owner, url)).toBe(true);
  media.release(owner, m.grantId);
  expect(media.allowed(owner, url)).toBe(false);
});
it.each(['delete', 'revision', 'fingerprint', 'pending-delete', 'window'] as const)(
  'revokes %s before the next resource request',
  async (change) => {
    const m = (await manifest())!,
      url = m.attachments[0]!.url!;
    if (change === 'delete') db.prepare("UPDATE source_records SET state='deleted' WHERE id='gmail:photo'").run();
    if (change === 'revision') db.prepare("UPDATE source_records SET revision=revision+1 WHERE id='gmail:photo'").run();
    if (change === 'fingerprint') db.prepare("UPDATE gmail_attachments SET fingerprint='new' WHERE id=?").run(fileId);
    if (change === 'pending-delete')
      db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(account);
    if (change === 'window') media.releaseWindow(owner.window);
    expect(media.allowed(owner, url)).toBe(false);
    expect((await mediaResponse(media, new Request(url))).status).toBe(403);
  },
);
it('never grants a stale delayed reader response or a released selection', async () => {
  const read = readContentMedia(db, 'gmail:photo');
  const stale = createContentMedia({
    db: () => db,
    root: () => root,
    reader: () => ({
      read: async () => {
        db.prepare("UPDATE source_records SET revision=2 WHERE id='gmail:photo'").run();
        return read as never;
      },
    }),
  });
  try {
    expect(await stale.prepare(owner, 'gmail:photo', () => true)).toBeNull();
    expect(await media.prepare(owner, 'gmail:photo', () => false)).toBeNull();
  } finally {
    stale.dispose();
  }
});
it('refuses symlinks, different-sized legacy copies and replaced inodes', async () => {
  const m = (await manifest())!,
    url = m.attachments[0]!.url!;
  await rename(join(root, relative), join(root, relative + '.old'));
  await writeFile(join(root, relative), bytes);
  expect((await mediaResponse(media, new Request(url))).status).toBe(403);
  await rm(join(root, relative));
  const accountDirectory = join(root, relative.split('/')[0]!);
  if (process.platform === 'win32') {
    await rename(accountDirectory, accountDirectory + '.linked-source');
    await symlink(accountDirectory + '.linked-source', accountDirectory, 'junction');
  } else await symlink(join(root, relative + '.old'), join(root, relative));
  expect((await manifest())!.attachments[0]!.url).toBeNull();
  if (process.platform === 'win32') {
    await rmdir(accountDirectory);
    await rename(accountDirectory + '.linked-source', accountDirectory);
  } else await rm(join(root, relative));
  await writeFile(join(root, relative), 'changed');
  expect((await manifest())!.attachments[0]!.url).toBeNull();
});
it('streams only the requested bytes, handles HEAD/416 and releases the descriptor', async () => {
  const url = (await manifest())!.attachments[0]!.url!;
  const response = await mediaResponse(media, new Request(url, { headers: { Range: 'bytes=2-5' } }));
  expect(response.status).toBe(206);
  expect(response.headers.get('content-range')).toBe(`bytes 2-5/${bytes.length}`);
  expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes.subarray(2, 6));
  const head = await mediaResponse(media, new Request(url, { method: 'HEAD' }));
  expect(head.headers.get('content-length')).toBe(String(bytes.length));
  expect(await head.text()).toBe('');
  expect((await mediaResponse(media, new Request(url, { headers: { Range: `bytes=${bytes.length}-` } }))).status).toBe(
    416,
  );
});
it('revocation aborts an active bounded stream', async () => {
  const m = (await manifest())!,
    url = m.attachments[0]!.url!;
  const response = await mediaResponse(media, new Request(url));
  media.release(owner, m.grantId);
  await expect(response.arrayBuffer()).rejects.toThrow();
});

it('refuses retired or mismatched stored filename reservations', async () => {
  const opened = await openSourceFile(root, account, relative, { size: bytes.length });
  await opened.file.close();
  db.prepare(
    "INSERT INTO source_file_names(source,account_id,attachment_id,fingerprint,basename,name_key,minute,token,device,inode) VALUES('gmail',?,?,?,?,?,'202609281200','token',?,?)",
  ).run(account, fileId, 'wrong', 'original.png', 'original.png', opened.identity.device, opened.identity.inode);
  expect((await manifest())!.attachments[0]!.url).toBeNull();
});
it('reads a large original in bounded chunks and cancels the descriptor rather than buffering an IPC payload', async () => {
  const path = join(root, relative),
    large = await fsOpen(path, 'r+');
  try {
    await large.truncate(64 * 1024 * 1024);
  } finally {
    await large.close();
  }
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  db.prepare('UPDATE gmail_attachment_downloads SET byte_count=?,digest=? WHERE attachment_id=?').run(
    64 * 1024 * 1024,
    digest.digest('hex'),
    fileId,
  );
  const m = (await manifest())!,
    url = m.attachments[0]!.url!;
  expect(JSON.stringify(m).length).toBeLessThan(1500);
  const opened = (await media.open(url))!;
  let transport: ReadStream | undefined;
  const original = opened.file.createReadStream.bind(opened.file);
  vi.spyOn(opened.file, 'createReadStream').mockImplementation((options) => {
    transport = original(options);
    return transport;
  });
  const response = await mediaResponse({ open: async () => opened }, new Request(url));
  expect(response.headers.get('content-length')).toBe(String(64 * 1024 * 1024));
  const reader = response.body!.getReader();
  const chunk = await reader.read();
  expect(chunk.value!.length).toBeLessThanOrEqual(64 * 1024);
  // A stalled consumer must not let the Web Stream bridge prebuffer the entire original.
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(transport!.bytesRead).toBeLessThanOrEqual(4 * 64 * 1024);
  await reader.cancel();
  await expect.poll(() => opened.file.fd).toBe(-1);
  media.release(owner, m.grantId);
  expect((await mediaResponse(media, new Request(url, { headers: { Range: 'bytes=1000-' } }))).status).toBe(403);
});

it('keeps empty originals available to Reveal without issuing a native decoder URL', async () => {
  await writeFile(join(root, relative), '');
  db.prepare('UPDATE gmail_attachment_downloads SET byte_count=0,digest=? WHERE attachment_id=?').run(
    createHash('sha256').update('').digest('hex'),
    fileId,
  );
  const m = (await manifest())!;
  expect(m.attachments[0]).toMatchObject({ url: null, preview: 'unsupported', state: 'downloaded' });
  expect(media.allowed(owner, `brief-media://content/${m.grantId}/${fileId}`)).toBe(false);
  expect(await readFile(join(root, relative))).toHaveLength(0);
});
it('unsupported originals retain their acquisition status and bytes', async () => {
  db.prepare("UPDATE gmail_attachments SET mime_type='application/vnd.ms-excel' WHERE id=?").run(fileId);
  const m = (await manifest())!;
  expect(m.attachments[0]).toMatchObject({ kind: 'unsupported', state: 'downloaded', url: null });
  expect(
    db.prepare('SELECT state,byte_count FROM gmail_attachment_downloads WHERE attachment_id=?').get(fileId),
  ).toEqual({ state: 'downloaded', byte_count: bytes.length });
});
it.each(['APPLICATION/OCTET-STREAM', 'application/octet-stream; name=photo.png'])(
  'recognizes bounded PNG headers with generic MIME variant %s',
  async (mime) => {
    const png = Buffer.alloc(24);
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
    png.writeUInt32BE(13, 8);
    png.write('IHDR', 12);
    png.writeUInt32BE(1, 16);
    png.writeUInt32BE(1, 20);
    await writeFile(join(root, relative), png);
    db.prepare('UPDATE gmail_attachments SET mime_type=? WHERE id=?').run(mime, fileId);
    db.prepare('UPDATE gmail_attachment_downloads SET byte_count=?,digest=? WHERE attachment_id=?').run(
      png.length,
      createHash('sha256').update(png).digest('hex'),
      fileId,
    );
    const m = (await manifest())!;
    expect(m.attachments[0]).toMatchObject({ kind: 'image', mimeType: 'image/png' });
    expect(m.attachments[0]!.url).toMatch(/^brief-media:/);
  },
);
it('cancels legacy verification while hashing, closes its descriptor and ignores foreign-owner cancellation', async () => {
  const path = join(root, relative),
    large = await fsOpen(path, 'r+');
  try {
    await large.truncate(8 * 1024 * 1024);
  } finally {
    await large.close();
  }
  db.prepare('UPDATE gmail_attachment_downloads SET byte_count=? WHERE attachment_id=?').run(8 * 1024 * 1024, fileId);
  const requestId = 'c'.repeat(64),
    originalOpen = fileSafety.openSourceFile;
  let transport: ReadStream | undefined, descriptor: Awaited<ReturnType<typeof originalOpen>> | undefined;
  vi.spyOn(fileSafety, 'openSourceFile').mockImplementation(async (...args) => {
    descriptor = await originalOpen(...args);
    const createStream = descriptor.file.createReadStream.bind(descriptor.file);
    vi.spyOn(descriptor.file, 'createReadStream').mockImplementation((options) => {
      transport = createStream(options);
      transport.once('data', () => {
        media.release({ window: 2, frame: '2:1' }, requestId);
        expect(options?.signal?.aborted).toBe(false);
        media.release(owner, requestId);
        expect(options?.signal?.aborted).toBe(true);
      });
      return transport;
    });
    return descriptor;
  });
  expect(await media.prepare(owner, 'gmail:photo', () => true, undefined, requestId)).toBeNull();
  expect(transport!.destroyed).toBe(true);
  expect(transport!.bytesRead).toBeLessThanOrEqual(2 * 64 * 1024);
  expect(descriptor!.file.fd).toBe(-1);
});
it('cancels a pending reader reply on window cleanup without issuing authority', async () => {
  let reply!: (value: ReturnType<typeof readContentMedia>) => void;
  const read = new Promise<ReturnType<typeof readContentMedia>>((resolve) => {
    reply = resolve;
  });
  const pendingMedia = createContentMedia({
    db: () => db,
    root: () => root,
    reader: () => ({ read: async () => (await read) as never }),
  });
  try {
    const preparing = pendingMedia.prepare(owner, 'gmail:photo', () => true, undefined, 'd'.repeat(64));
    pendingMedia.releaseWindow(owner.window);
    reply(readContentMedia(db, 'gmail:photo'));
    expect(await preparing).toBeNull();
  } finally {
    pendingMedia.dispose();
  }
});
it('offers PDF and SVG without decoder URLs and rejects cross-record work before invoking conversion', async () => {
  const work = vi.fn(),
    pdf = vi.fn();
  const scoped = createContentMedia({
    db: () => db,
    root: () => root,
    reader: () => inProcessReader(() => db),
    pipeline: { prepare: work, release: vi.fn(), reconcile: vi.fn(async () => {}) } as never,
    pdf: { open: pdf, stop: vi.fn() },
  });
  try {
    for (const mime of ['application/pdf', 'image/svg+xml']) {
      db.prepare('UPDATE gmail_attachments SET mime_type=? WHERE id=?').run(mime, fileId);
      const view = (await scoped.prepare(owner, 'gmail:photo', () => true))!;
      expect(view.attachments[0]).toMatchObject({ url: null, preview: 'unprepared' });
      const guessed = `brief-media://content/${view.grantId}/${fileId}`;
      expect(await scoped.open(guessed)).toBeNull();
      expect(
        await scoped.prepareFile(owner, {
          grantId: view.grantId,
          fileId: 'f'.repeat(64),
          requestId: 'a'.repeat(64),
          page: 0,
          normalize: false,
        }),
      ).toBeNull();
      expect(
        await scoped.prepareFile(
          { window: 2, frame: '1:1' },
          { grantId: view.grantId, fileId, requestId: 'b'.repeat(64), page: 0, normalize: false },
        ),
      ).toBeNull();
      expect(await scoped.openPdf({ window: 2, frame: '1:1' }, view.grantId, fileId)).toBe(false);
      expect(work).not.toHaveBeenCalled();
      expect(pdf).not.toHaveBeenCalled();
      scoped.release(owner, view.grantId);
    }
  } finally {
    scoped.dispose();
  }
});
it('grants only verified derivative descriptors, checks the original inode and cancels derivative streams on release', async () => {
  db.prepare("UPDATE gmail_attachments SET mime_type='image/tiff' WHERE id=?").run(fileId);
  const cacheRoot = join(root, 'cache'),
    output = account + '/preview';
  await mkdir(join(cacheRoot, account), { recursive: true });
  await writeFile(join(cacheRoot, output), bytes);
  const checked = await openSourceFile(cacheRoot, account, output, { size: bytes.length });
  await checked.file.close();
  const pipeline = {
    prepare: vi.fn(async () => ({
      root: cacheRoot,
      relative: output,
      entry: {
        identity: checked.identity,
        mimeType: 'image/png',
        pages: 2,
        page: 0,
        width: 128,
        height: 96,
        limited: false,
      },
    })),
    release: vi.fn(async () => {}),
    reconcile: vi.fn(async () => {}),
  };
  const scoped = createContentMedia({
    db: () => db,
    root: () => root,
    reader: () => inProcessReader(() => db),
    pipeline: pipeline as never,
  });
  try {
    const grant = (await scoped.prepare(owner, 'gmail:photo', () => true))!;
    expect(grant.attachments[0]?.url).toBeNull();
    const token = 'c'.repeat(64),
      preview = (await scoped.prepareFile(owner, {
        grantId: grant.grantId,
        fileId,
        requestId: token,
        page: 0,
        normalize: false,
      }))!;
    expect(preview).toMatchObject({ preview: 'ready', pages: 2, page: 0 });
    expect(JSON.stringify(preview)).not.toContain(root);
    expect(preview.url).not.toContain(fileId);
    expect(scoped.allowed(owner, preview.url!)).toBe(true);
    const response = await mediaResponse(scoped, new Request(preview.url!));
    scoped.release(owner, token);
    await expect(response.arrayBuffer()).rejects.toThrow();
    expect(pipeline.release).toHaveBeenCalledWith(token);
    const next = (await scoped.prepareFile(owner, {
      grantId: grant.grantId,
      fileId,
      requestId: 'd'.repeat(64),
      page: 0,
      normalize: false,
    }))!;
    await rename(join(root, relative), join(root, relative + '.original'));
    await writeFile(join(root, relative), bytes);
    expect((await mediaResponse(scoped, new Request(next.url!))).status).toBe(403);
  } finally {
    scoped.dispose();
  }
});

it('advertises preparation only after verifying a complete readable local copy, preserving source transfer state', async () => {
  for (const mime of ['image/png', 'image/heic', 'audio/mp4', 'video/x-msvideo', 'application/pdf']) {
    db.prepare('UPDATE gmail_attachments SET mime_type=? WHERE id=?').run(mime, fileId);
    for (const local of [
      {
        state: 'pending',
        path: relative,
        size: bytes.length,
        digest: createHash('sha256').update(bytes).digest('hex'),
      },
      { state: 'failed', path: relative, size: bytes.length, digest: createHash('sha256').update(bytes).digest('hex') },
      {
        state: 'missing',
        path: relative,
        size: bytes.length,
        digest: createHash('sha256').update(bytes).digest('hex'),
      },
      { state: 'downloaded', path: null, size: bytes.length, digest: createHash('sha256').update(bytes).digest('hex') },
      { state: 'downloaded', path: relative, size: null, digest: createHash('sha256').update(bytes).digest('hex') },
      { state: 'downloaded', path: relative, size: bytes.length, digest: null },
      {
        state: 'downloaded',
        path: account + '/missing',
        size: bytes.length,
        digest: createHash('sha256').update(bytes).digest('hex'),
      },
    ]) {
      db.prepare(
        'UPDATE gmail_attachment_downloads SET state=?,relative_path=?,byte_count=?,digest=? WHERE attachment_id=?',
      ).run(local.state, local.path, local.size, local.digest, fileId);
      const m = (await manifest())!,
        file = m.attachments[0]!;
      expect(file.url).toBeNull();
      expect(file.preview).not.toBe('unprepared');
      expect(file.state).toBe(local.state);
      expect(
        await media.prepareFile(owner, {
          grantId: m.grantId,
          fileId,
          requestId: 'e'.repeat(64),
          page: 0,
          normalize: false,
        }),
      ).toBeNull();
      expect(await media.openPdf(owner, m.grantId, fileId)).toBe(false);
      media.release(owner, m.grantId);
    }
  }
});

it('leases conversation thumbnails as images only, never the original, and prepares them only as low-priority stills (D106)', async () => {
  const cacheRoot = join(root, 'cache'),
    output = account + '/thumb';
  await mkdir(join(cacheRoot, account), { recursive: true });
  await writeFile(join(cacheRoot, output), bytes);
  const checked = await openSourceFile(cacheRoot, account, output, { size: bytes.length });
  await checked.file.close();
  const pipeline = {
    prepare: vi.fn(async () => ({
      root: cacheRoot,
      relative: output,
      entry: {
        identity: checked.identity,
        mimeType: 'image/jpeg',
        pages: 1,
        page: 0,
        width: 320,
        height: 240,
        limited: true,
      },
    })),
    release: vi.fn(async () => {}),
    reconcile: vi.fn(async () => {}),
  };
  const pdf = vi.fn();
  const scoped = createContentMedia({
    db: () => db,
    root: () => root,
    reader: () => inProcessReader(() => db),
    pipeline: pipeline as never,
    pdf: { open: pdf, stop: vi.fn() },
  });
  try {
    const [lease] = await scoped.previewLease(owner, ['gmail:photo', 'gmail:photo'], () => true);
    expect(lease?.attachments).toHaveLength(1);
    // A native PNG gets no decoder URL to its original on a thumbnail grant.
    expect(lease!.attachments[0]).toMatchObject({ kind: 'image', url: null, preview: 'unprepared' });
    expect(scoped.allowed(owner, `brief-media://content/${lease!.grantId}/${fileId}`)).toBe(false);
    expect(
      await scoped.prepareFile(owner, {
        grantId: lease!.grantId,
        fileId,
        requestId: 'e'.repeat(64),
        page: 1,
        normalize: false,
      }),
    ).toBeNull();
    const still = (await scoped.prepareFile(owner, {
      grantId: lease!.grantId,
      fileId,
      requestId: 'f'.repeat(64),
      page: 0,
      normalize: false,
    }))!;
    expect(pipeline.prepare).toHaveBeenCalledWith(expect.anything(), 0, false, 'f'.repeat(64), true);
    expect(still).toMatchObject({ preview: 'limited', url: expect.stringMatching(/^brief-media:/) });
    expect(scoped.allowed(owner, still.url!)).toBe(true);
    expect(scoped.allowed({ window: 2, frame: '2:1' }, still.url!)).toBe(false);
    expect(await scoped.openPdf(owner, lease!.grantId, fileId)).toBe(false);
    expect(pdf).not.toHaveBeenCalled();
    scoped.release(owner, lease!.grantId);
    expect(scoped.allowed(owner, still.url!)).toBe(false);
  } finally {
    scoped.dispose();
  }
});

it('leaves out non-image, not-downloaded and PDF attachments from a thumbnail lease and never acquires them', async () => {
  const acquire = vi.spyOn(fileSafety, 'openSourceFile');
  for (const [mime, state] of [
    ['application/pdf', 'downloaded'],
    ['video/mp4', 'downloaded'],
    ['image/png', 'pending'],
    ['image/png', 'failed'],
  ] as const) {
    db.prepare('UPDATE gmail_attachments SET mime_type=? WHERE id=?').run(mime, fileId);
    db.prepare('UPDATE gmail_attachment_downloads SET state=? WHERE attachment_id=?').run(state, fileId);
    acquire.mockClear();
    const [lease] = await media.previewLease(owner, ['gmail:photo'], () => true);
    if (mime === 'image/png') expect(lease?.attachments[0]).toMatchObject({ kind: 'image', url: null, state });
    else expect(lease?.attachments).toEqual([]);
    if (state !== 'downloaded') expect(acquire).not.toHaveBeenCalled();
    if (lease) media.release(owner, lease.grantId);
  }
  // A lease names at most 20 records, and stops when its frame is gone.
  expect(await media.previewLease(owner, ['gmail:photo'], () => false)).toEqual([]);
});

// Value: protects=a downloaded Outlook image yields a playable manifest entry as Gmail's does, and a cloud link never appears (add-microsoft-outlook-mail 10.3); fails_when=outlook-mail is not a media source (no manifest) or the link is listed; why_new=Outlook had no media; seam=none
it('grants a downloaded Outlook image like a Gmail one, and lists no cloud link', async () => {
  const r = seedRecord(db, 'outlook-mail', 'photo', {
    edit: (p) => {
      if (p.source === 'outlook-mail')
        p.attachments = [
          {
            attachmentId: 'image',
            kind: 'file',
            filename: 'photo.png',
            mimeType: 'image/png',
            size: bytes.length,
            isInline: false,
            contentId: null,
            link: null,
          },
          {
            attachmentId: 'link',
            kind: 'reference',
            filename: 'Plan',
            mimeType: 'application/octet-stream',
            size: null,
            isInline: false,
            contentId: null,
            link: 'https://contoso.sharepoint.com/plan',
          },
        ];
    },
  });
  const image = db
    .prepare("SELECT id FROM outlook_mail_attachments WHERE record_id=? AND kind='file'")
    .pluck()
    .get(r.id) as string;
  const outlookRoot = join(root, 'outlook-mail');
  await mkdir(join(outlookRoot, r.account_id), { recursive: true });
  await writeFile(join(outlookRoot, r.account_id, 'original.png'), bytes);
  db.prepare(
    "UPDATE outlook_mail_attachment_downloads SET state='downloaded',phase='ready',relative_path=?,byte_count=?,digest=? WHERE attachment_id=?",
  ).run(r.account_id + '/original.png', bytes.length, createHash('sha256').update(bytes).digest('hex'), image);
  const scoped = createContentMedia({
    db: () => db,
    reader: () => inProcessReader(() => db),
    root: (source) => (source === 'outlook-mail' ? outlookRoot : root),
  });
  try {
    const m = (await scoped.prepare(owner, r.id, () => true))!;
    expect(m).toMatchObject({ source: 'outlook-mail', recordId: r.id, accountId: r.account_id });
    expect(m.attachments.map((a) => [a.id, a.kind, a.state])).toEqual([[image, 'image', 'downloaded']]);
    expect(m.attachments[0]!.url).not.toBeNull();
    scoped.release(owner, m.grantId);
  } finally {
    scoped.dispose();
  }
});

// Retained and purged records (retain-deleted-source-records, plan section 7).
/** The source's own deletion of gmail:photo through the owner ingestion uses: its version first, then the mark. */
function deleteAtSource(): void {
  const record = getSourceRecord(db, 'gmail:photo')!;
  db.transaction(() => {
    captureSourceVersion(db, record, RETRIEVAL_REPOSITORIES.gmail.readStored(db, record)!, 1);
    retainSourceDeletedRecords(db, RETRIEVAL_REPOSITORIES.gmail, [record], 0, {
      reason: 'gmail-deleted',
      sourceDeletedAt: null,
      observedAt: 2,
    });
  })();
}
/** Delete from Brief's acceptance (main's one small transaction); returns the epoch revocation names. */
function acceptPurge(): number {
  return acceptRecordDeletion(db, previewRecordDeletion(db, 'gmail:photo')!, 3).epoch;
}
const digestOf = async (path: string): Promise<string> =>
  createHash('sha256')
    .update(await readFile(path))
    .digest('hex');

it('serves a source-deleted record’s verified held copy through its retained detail, never through a thumbnail lease', async () => {
  const before = await digestOf(join(root, relative));
  deleteAtSource();
  // Inbox, chat histories and Ask's thread pane read current records: their reader grant is refused.
  expect(await manifest()).toBeNull();
  const m = (await media.prepare(owner, 'gmail:photo', () => true, undefined, undefined, 'retained-reader'))!;
  const url = m.attachments[0]!.url!;
  const retainedSourceGrant = { allowed: media.allowed(owner, url) };
  expect(retainedSourceGrant.allowed).toBe(true);
  expect(Buffer.from(await (await mediaResponse(media, new Request(url))).arrayBuffer())).toEqual(bytes);
  // A Contact conversation's thumbnails are current activity: a retained record gets none.
  expect(await media.previewLease(owner, ['gmail:photo'], () => true)).toEqual([]);
  expect(await digestOf(join(root, relative))).toBe(before);
});

function scopedMedia() {
  const pipeline = {
    prepare: vi.fn(
      () =>
        new Promise<never>(() => {
          /* A conversion still running when the purge is accepted. */
        }),
    ),
    release: vi.fn(async () => {}),
    reconcile: vi.fn(async () => {}),
    revokeRecord: vi.fn(),
    deleteRecord: vi.fn(async () => {}),
  };
  const documents: PdfDocument[] = [];
  const pdf = { open: vi.fn(async (d: PdfDocument) => void documents.push(d)), stop: vi.fn(), closeRecord: vi.fn() };
  const scoped = createContentMedia({
    db: () => db,
    root: () => root,
    reader: () => inProcessReader(() => db),
    pipeline: pipeline as never,
    pdf,
  });
  return { scoped, pipeline, pdf, documents };
}

it('revokes a purged record’s open grant and its stream at acceptance, and grants or reuses nothing after', async () => {
  const { scoped, pipeline } = scopedMedia();
  try {
    deleteAtSource();
    const m = (await scoped.prepare(owner, 'gmail:photo', () => true, undefined, undefined, 'retained-reader'))!;
    const url = m.attachments[0]!.url!;
    expect(scoped.allowed(owner, url)).toBe(true);
    const streaming = await mediaResponse(scoped, new Request(url));
    scoped.revokeRecordMedia('gmail:photo', acceptPurge());
    const grantAfterPurge = { allowed: scoped.allowed(owner, url) };
    expect(grantAfterPurge.allowed).toBe(false);
    await expect(streaming.arrayBuffer()).rejects.toThrow();
    expect((await mediaResponse(scoped, new Request(url))).status).toBe(403);
    expect(pipeline.revokeRecord).toHaveBeenCalledWith('gmail:photo');
    expect(await scoped.prepare(owner, 'gmail:photo', () => true, m.grantId, undefined, 'retained-reader')).toBeNull();
    expect(await scoped.prepare(owner, 'gmail:photo', () => true, undefined, undefined, 'retained-reader')).toBeNull();
  } finally {
    scoped.dispose();
  }
  // Revocation removes nothing on disk: only the purge's own file owner does.
  expect(await readFile(join(root, relative))).toEqual(bytes);
});

it('cancels a purged record’s running conversion, whose late result is never granted', async () => {
  const { scoped, pipeline } = scopedMedia();
  try {
    db.prepare("UPDATE gmail_attachments SET mime_type='image/tiff' WHERE id=?").run(fileId);
    deleteAtSource();
    const m = (await scoped.prepare(owner, 'gmail:photo', () => true, undefined, undefined, 'retained-reader'))!;
    const converting = scoped.prepareFile(owner, {
      grantId: m.grantId,
      fileId,
      requestId: 'a'.repeat(64),
      page: 0,
      normalize: false,
    });
    await vi.waitFor(() => expect(pipeline.prepare).toHaveBeenCalled());
    scoped.revokeRecordMedia('gmail:photo', acceptPurge());
    expect(pipeline.release).toHaveBeenCalledWith('a'.repeat(64));
    expect(pipeline.revokeRecord).toHaveBeenCalledWith('gmail:photo');
    void converting;
  } finally {
    scoped.dispose();
  }
});

it('prepares one selected PDF and only gives its descriptor to its owning window', async () => {
  db.prepare("UPDATE gmail_attachments SET mime_type='application/pdf' WHERE id=?").run(fileId);
  const { scoped } = scopedMedia();
  try {
    const manifest = await scoped.prepare(owner, 'gmail:photo', () => true, undefined, undefined, 'reader', fileId);
    if (!manifest) throw new Error('Fixture PDF did not verify');
    expect(manifest.attachments.map((file) => file.id)).toEqual([fileId]);
    expect(scoped.pdfDocument({ ...owner, window: owner.window + 1 }, manifest.grantId, fileId)).toBeNull();
    expect(scoped.pdfDocument(owner, manifest.grantId, 'another-file')).toBeNull();
    const document = scoped.pdfDocument(owner, manifest.grantId, fileId);
    expect(document?.recordId).toBe('gmail:photo');
    const opened = await document?.open();
    expect(opened?.mimeType).toBe('application/pdf');
    await opened?.file.close();
    scoped.release(owner, manifest.grantId);
    expect(await document?.open()).toBeNull();
  } finally {
    scoped.dispose();
  }
});

it('closes a purged record’s PDF windows and refuses to open another', async () => {
  const { scoped, pdf, documents } = scopedMedia();
  try {
    db.prepare("UPDATE gmail_attachments SET mime_type='application/pdf' WHERE id=?").run(fileId);
    deleteAtSource();
    const m = (await scoped.prepare(owner, 'gmail:photo', () => true, undefined, undefined, 'retained-reader'))!;
    expect(await scoped.openPdf(owner, m.grantId, fileId)).toBe(true);
    expect(documents.map((d) => d.recordId)).toEqual(['gmail:photo']);
    scoped.revokeRecordMedia('gmail:photo', acceptPurge());
    expect(pdf.closeRecord).toHaveBeenCalledWith('gmail:photo');
    const activePdfWindowsForRecord = documents.filter((d) => d.recordId === 'gmail:photo' && !d.signal.aborted).length;
    expect(activePdfWindowsForRecord).toBe(0);
    expect(await documents[0]!.open()).toBeNull();
    expect(await scoped.openPdf(owner, m.grantId, fileId)).toBe(false);
  } finally {
    scoped.dispose();
  }
});

it('discards a selection still reading when the purge lands', async () => {
  let reply!: (value: ReturnType<typeof readContentMedia>) => void;
  const delayed = createContentMedia({
    db: () => db,
    root: () => root,
    reader: () => ({
      read: async () =>
        (await new Promise<ReturnType<typeof readContentMedia>>((resolve) => {
          reply = resolve;
        })) as never,
    }),
  });
  try {
    deleteAtSource();
    const late = delayed.prepare(owner, 'gmail:photo', () => true, undefined, undefined, 'retained-reader');
    await vi.waitFor(() => expect(reply).toBeDefined());
    const held = readContentMedia(db, 'gmail:photo');
    delayed.revokeRecordMedia('gmail:photo', acceptPurge());
    reply(held);
    expect(await late).toBeNull();
  } finally {
    delayed.dispose();
  }
});

it('a revocation for an older epoch never touches a grant issued after it', async () => {
  const m = (await manifest())!;
  media.revokeRecordMedia('gmail:photo', 0);
  expect(media.allowed(owner, m.attachments[0]!.url!)).toBe(true);
});

it('holds a record’s revocation only until the purge has cleaned its media', async () => {
  const { scoped } = scopedMedia();
  try {
    deleteAtSource();
    scoped.revokeRecordMedia('gmail:photo', acceptPurge());
    expect(scoped.revokedRecords()).toBe(1);
    await scoped.cleanupRecordMedia('gmail', 'acct', 'gmail:photo');
    expect(scoped.revokedRecords()).toBe(0);
  } finally {
    scoped.dispose();
  }
});

it('saved evidence, citation previews and tool activity hold no decoder: no media hook, grant or media URL', () => {
  for (const file of [
    'src/renderer/src/pages/SavedSourcePage.tsx',
    'src/renderer/src/components/ask/CitationPreview.tsx',
    'src/renderer/src/components/ask/SavedSourcesRail.tsx',
    'src/renderer/src/components/ask/ToolCallBlock.tsx',
  ]) {
    const text = readFileSync(resolve(file), 'utf8');
    expect(text).not.toMatch(
      /useContentMedia|useMediaPreparation|content-detail\/ContentMedia|MediaGallery|brief-media:/,
    );
  }
});

it('uses the shared owner for Teams image and PDF grants and stops after revocation', async () => {
  let current = true;
  const open = async (signal: AbortSignal) => {
    const file = await fsOpen(join(root, relative), 'r');
    const stat = await file.stat();
    return {
      file,
      identity: { device: stat.dev, inode: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs },
      mimeType: 'image/png',
      signal,
    };
  };
  const grant = await media.previewTeams(owner, 'photo.png', () => current, { open, mimeType: 'image/png' });
  if (!grant) throw Error('expected an image');
  expect(media.allowed(owner, grant.url)).toBe(true);
  expect(media.allowed({ ...owner, window: 2 }, grant.url)).toBe(false);
  expect(Buffer.from(await (await mediaResponse(media, new Request(grant.url))).arrayBuffer())).toEqual(bytes);
  current = false;
  expect((await mediaResponse(media, new Request(grant.url))).status).toBe(403);
  current = true;
  const pdf = vi.fn(async (_document: PdfDocument) => {});
  const viewer = createContentMedia({
    db: () => db,
    reader: () => inProcessReader(() => db),
    root: () => root,
    pdf: { open: pdf, stop: () => {} },
  });
  try {
    await expect(
      viewer.previewTeams(owner, 'bad.svg', () => current, { open, mimeType: 'image/svg+xml' }),
    ).rejects.toThrow();
    await viewer.previewTeams(owner, 'notes.pdf', () => current, {
      open: async (signal) => ({ ...(await open(signal)), mimeType: 'application/pdf' }),
      mimeType: 'application/pdf',
    });
    expect(pdf).toHaveBeenCalledTimes(1);
    const doc = pdf.mock.calls[0]![0];
    const opened = await doc.open();
    expect(opened?.mimeType).toBe('application/pdf');
    await opened?.file.close();
    current = false;
    expect(await doc.open()).toBeNull();
  } finally {
    viewer.dispose();
  }
});
