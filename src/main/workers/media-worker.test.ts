import { expect, it } from 'vitest';
import { mkdtemp, rm, readFile, mkdir, writeFile, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { performMediaWork } from './media-worker';
import { openSelectedSourceFile } from '../storage/sourceFileSafety';
const mediaIdentity = async (path: string) => {
  const opened = await openSelectedSourceFile(path);
  try {
    return opened.identity;
  } finally {
    await opened.file.close();
  }
};
import type { MediaOriginal } from './media-worker-protocol';
const fixtures = resolve('src/connectors/testing/media/formats'),
  font = resolve('resources/reader-media/pdfjs/web/standard_fonts/LiberationSans-Regular.ttf');
it('uses real selected image decoders, preserves originals and rejects corrupt/over-budget inputs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'brief-image-worker-test-'));
  try {
    for (const [name, conversion, page, width, height, pages] of [
      ['photo.heic', 'heif', 0, 128, 96, 1],
      ['primary-images.heif', 'heif', 1, 128, 96, 2],
      ['pages.tiff', 'tiff', 1, 128, 96, 2],
      ['rotated.tiff', 'tiff', 0, 96, 128, 1],
      ['static.svg', 'svg', 0, 128, 96, 1],
      ['embedded-raster.svg', 'svg', 0, 128, 96, 1],
    ] as const) {
      const input = join(fixtures, name),
        before = await readFile(input);
      expect(
        await performMediaWork({ type: 'image', input, output: join(dir, name + '.preview'), conversion, page, font }),
      ).toMatchObject({ width, height, pages, page });
      expect(await readFile(input)).toEqual(before);
    }
    for (const [name, conversion] of [
      ['corrupt.heic', 'heif'],
      ['corrupt.tiff', 'tiff'],
      ['page-limit.tiff', 'tiff'],
      ['pixel-limit.svg', 'svg'],
    ] as const) {
      await expect(
        performMediaWork({
          type: 'image',
          input: join(fixtures, name),
          output: join(dir, name + '.bad'),
          conversion,
          page: 0,
          font,
        }),
      ).rejects.toThrow();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);
it('stages only a descriptor-verified original and refuses changed identities/digests/symlinks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'brief-image-stage-test-'));
  try {
    const root = join(dir, 'source');
    await mkdir(join(root, 'account'), { recursive: true });
    const path = join(root, 'account/photo');
    const bytes = await readFile(join(fixtures, 'photo.heic'));
    await writeFile(path, bytes);
    const identity = await mediaIdentity(path);
    const original: MediaOriginal = {
      root,
      account: 'account',
      relative: 'account/photo',
      digest: createHash('sha256').update(bytes).digest('hex'),
      identity,
    };
    await mkdir(join(dir, 'job'));
    expect(await performMediaWork({ type: 'stage', original, directory: join(dir, 'job'), limit: bytes.length })).toBe(
      join(dir, 'job/input'),
    );
    expect(await readFile(join(dir, 'job/input'))).toEqual(bytes);
    const otherFile = join(dir, 'other-file');
    await writeFile(otherFile, 'another owned file');
    const otherIdentity = await mediaIdentity(otherFile);
    expect(otherIdentity.inode).not.toBe(identity.inode);
    await expect(
      performMediaWork({
        type: 'stage',
        original: {
          ...original,
          identity: {
            ...original.identity,
            inode: otherIdentity.inode,
          },
        },
        directory: join(dir, 'job'),
        limit: bytes.length,
      }),
    ).rejects.toThrow();
    await mkdir(join(dir, 'wrong'));
    await expect(
      performMediaWork({
        type: 'stage',
        original: { ...original, digest: '0'.repeat(64) },
        directory: join(dir, 'wrong'),
        limit: bytes.length,
      }),
    ).rejects.toThrow('media-file-changed');
    await rm(path);
    await symlink(
      process.platform === 'win32' ? join(dir, 'job') : join(dir, 'job/input'),
      path,
      process.platform === 'win32' ? 'junction' : 'file',
    );
    await expect(performMediaWork({ type: 'recognize', original, mime: null, uti: null })).rejects.toThrow();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it('recognizes generic static SVG only under bounded safe XML evidence and refuses explicit HTML', async () => {
  const path = join(fixtures, 'static.svg'),
    bytes = await readFile(path),
    identity = await mediaIdentity(path);
  const original: MediaOriginal = {
    root: resolve('src/connectors/testing/media'),
    account: 'formats',
    relative: 'formats/static.svg',
    digest: createHash('sha256').update(bytes).digest('hex'),
    identity,
  };
  expect(
    await performMediaWork({ type: 'recognize', original, mime: 'application/octet-stream', uti: null }),
  ).toMatchObject({ kind: 'image', conversion: 'svg' });
  expect(
    await performMediaWork({ type: 'recognize', original, mime: 'text/html', uti: 'public.svg-image' }),
  ).toBeNull();
});
it('makes a small conversation thumbnail from native and converted images without touching the original (D106)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'brief-thumbnail-worker-test-'));
  try {
    const photo = resolve('src/connectors/testing/media/photo.png'),
      before = await readFile(photo);
    const small = await performMediaWork({
      type: 'image',
      input: photo,
      output: join(dir, 'photo.thumb'),
      conversion: 'native',
      page: 0,
      font,
      edge: 32,
    });
    expect(small).toMatchObject({ page: 0, pages: 1 });
    const prepared = small as { width: number; height: number };
    expect(Math.max(prepared.width, prepared.height)).toBeLessThanOrEqual(32);
    expect(await readFile(photo)).toEqual(before);
    expect(
      await performMediaWork({
        type: 'image',
        input: join(fixtures, 'photo.heic'),
        output: join(dir, 'heic.thumb'),
        conversion: 'heif',
        page: 0,
        font,
        edge: 64,
      }),
    ).toMatchObject({ width: 64, height: 48 });
    // Native thumbnails are single stills, and refuse what is not a raster image.
    await expect(
      performMediaWork({
        type: 'image',
        input: photo,
        output: join(dir, 'page.thumb'),
        conversion: 'native',
        page: 1,
        font,
        edge: 32,
      }),
    ).rejects.toThrow('preview-page-invalid');
    await expect(
      performMediaWork({
        type: 'image',
        input: join(fixtures, 'static.svg'),
        output: join(dir, 'svg.thumb'),
        conversion: 'native',
        page: 0,
        font,
        edge: 32,
      }),
    ).rejects.toThrow();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);

// add-slack-custom-emoji-images D6: the first frame of an animated emoji, for a reader that asked for reduced motion.
it('writes the first frame of an animated image as a PNG, and refuses a link, a large input and other content', async () => {
  const { FIXTURE_EMOJI } = await import('../../connectors/slack/testing/emojiImages');
  const sharp = (await import('sharp')).default;
  const dir = await mkdtemp(join(tmpdir(), 'brief-still-worker-test-'));
  try {
    const gif = join(dir, 'party.gif'),
      output = join(dir, 'party.still.png');
    await writeFile(gif, Buffer.from(FIXTURE_EMOJI['party-blob'].base64, 'base64'));
    expect(await performMediaWork({ type: 'still', input: gif, output })).toBe('still');
    const meta = await sharp(await readFile(output), { animated: true }).metadata();
    expect([meta.format, meta.pages ?? 1, meta.width, meta.height]).toEqual(['png', 1, 2, 2]);
    await expect(readFile(output + '.part')).rejects.toThrow();

    const link = join(dir, 'link.gif');
    if (process.platform === 'win32') {
      const linkedDirectory = join(dir, 'linked-directory');
      await mkdir(linkedDirectory);
      await symlink(linkedDirectory, link, 'junction');
    } else await symlink(gif, link, 'file');
    await expect(performMediaWork({ type: 'still', input: link, output: join(dir, 'a.png') })).rejects.toThrow();
    const html = join(dir, 'page.gif');
    await writeFile(html, '<html>not an image</html>');
    await expect(performMediaWork({ type: 'still', input: html, output: join(dir, 'b.png') })).rejects.toThrow();
    const big = join(dir, 'big.gif');
    await writeFile(big, Buffer.alloc(2 * 1024 * 1024 + 1));
    await expect(performMediaWork({ type: 'still', input: big, output: join(dir, 'c.png') })).rejects.toThrow(
      'preview-input-limit',
    );
    for (const name of ['a.png', 'b.png', 'c.png']) await expect(readFile(join(dir, name))).rejects.toThrow();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
