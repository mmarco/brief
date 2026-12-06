/** No DB, connector, app or renderer access. Main owns job directories and publication. */
import { open, readFile, rename, rm, stat } from 'node:fs/promises';
import { constants, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import { Resvg } from '@resvg/resvg-js';
import { openSourceFile } from '../storage/sourceFileSafety';
import { MEDIA_POLICY, checkPages, checkPixels } from '../media/media-policy';
import { staticSvgEvidence } from '../../shared/node/staticSvg';
import {
  sourcePreviewType,
  sourcePreviewHeaderMime,
  SOURCE_PREVIEW_HEADER_BYTES,
} from '../../shared/node/sourceFileType';
import type {
  MediaWork,
  MediaWorkerRequest,
  MediaWorkerReply,
  MediaWorkerValue,
  PreparedImage,
} from './media-worker-protocol';
import { describeSyncError } from '../sourceSyncErrors';
const require = createRequire(import.meta.url);
sharp.cache(false);
sharp.concurrency(MEDIA_POLICY.threads);
async function image(work: Extract<MediaWork, { type: 'image' }>): Promise<PreparedImage> {
  const size = (await stat(work.input)).size;
  if (size > (work.conversion === 'svg' ? MEDIA_POLICY.svgInput : MEDIA_POLICY.imageInput))
    throw Error('preview-input-limit');
  let pages = 1,
    width = 0,
    height = 0,
    input: Buffer | string = work.input;
  if (work.conversion === 'heif') {
    const bytes = await readFile(work.input);
    const decode = require('heic-decode');
    const engine = require('libheif-js/wasm-bundle');
    await engine.ready;
    const decoder = new engine.HeifDecoder(),
      handles = decoder.decode(bytes);
    let order: number[];
    try {
      checkPages(handles.length);
      order = handles
        .map((handle: { is_primary(): boolean }, index: number) => ({ index, primary: handle.is_primary() }))
        .sort((a: { primary: boolean }, b: { primary: boolean }) => Number(b.primary) - Number(a.primary))
        .map((item: { index: number }) => item.index);
    } finally {
      for (const handle of handles) handle.free();
      decoder.decoder.delete();
    }
    const imageIndex = order[work.page];
    if (imageIndex === undefined) throw Error('preview-page-invalid');
    const images = await decode.all({ buffer: bytes });
    try {
      pages = images.length;
      checkPages(pages);
      const selected = images[imageIndex];
      if (!selected) throw Error('preview-page-invalid');
      width = selected.width;
      height = selected.height;
      checkPixels(width, height);
    } finally {
      images.dispose();
    }
    // Wrapper's .all is lazy: convert only the selected handle. Each image job
    // ends its utility process, releasing the wrapper's retained decoder handles.
    const converter = require('heic-convert');
    const conversions = await converter.all({ buffer: bytes, format: 'PNG' });
    input = Buffer.from(await conversions[imageIndex].convert());
  } else if (work.conversion === 'native') {
    if (work.page !== 0) throw Error('preview-page-invalid');
    const metadata = await sharp(work.input, { limitInputPixels: MEDIA_POLICY.pixels }).metadata();
    if (!['jpeg', 'png', 'gif', 'webp'].includes(metadata.format ?? '')) throw Error('preview-format-mismatch');
    width = metadata.width ?? 0;
    height = metadata.height ?? 0;
    checkPixels(width, height);
  } else if (work.conversion === 'tiff') {
    const metadata = await sharp(work.input, {
      page: work.page,
      pages: 1,
      limitInputPixels: MEDIA_POLICY.pixels,
    }).metadata();
    if (metadata.format !== 'tiff') throw Error('preview-format-mismatch');
    pages = metadata.pages ?? 1;
    checkPages(pages);
    if (work.page >= pages) throw Error('preview-page-invalid');
    width = metadata.width ?? 0;
    height = metadata.height ?? 0;
    checkPixels(width, height);
  } else {
    if (work.page !== 0) throw Error('preview-page-invalid');
    const bytes = await readFile(work.input),
      evidence = staticSvgEvidence(bytes);
    let rasterPixels = 0;
    for (const raster of evidence.rasters) {
      const metadata = await sharp(raster, { limitInputPixels: MEDIA_POLICY.pixels }).metadata();
      if (!['png', 'jpeg', 'webp'].includes(metadata.format ?? '')) throw Error('preview-svg-unsupported');
      checkPixels(metadata.width, metadata.height);
      rasterPixels += (metadata.width ?? 0) * (metadata.height ?? 0);
      if (rasterPixels > MEDIA_POLICY.pixels) throw Error('preview-pixel-limit');
    }
    const renderer = new Resvg(bytes, {
      font: { loadSystemFonts: false, fontFiles: [work.font], defaultFontFamily: 'Liberation Sans' },
      logLevel: 'off',
    });
    width = Math.ceil(renderer.width);
    height = Math.ceil(renderer.height);
    checkPixels(width, height);
    // resvg does not get a filesystem resolver; external references were also
    // refused above. Bound the raster before allocating its pixels.
    const bounded =
      Math.max(width, height) > MEDIA_POLICY.edge
        ? new Resvg(bytes, {
            font: { loadSystemFonts: false, fontFiles: [work.font], defaultFontFamily: 'Liberation Sans' },
            fitTo: { mode: width >= height ? 'width' : 'height', value: MEDIA_POLICY.edge },
            logLevel: 'off',
          })
        : renderer;
    if (bounded.imagesToResolve().length) throw Error('preview-svg-unsupported');
    input = bounded.render().asPng();
  }
  const edge = Math.min(work.edge ?? MEDIA_POLICY.edge, MEDIA_POLICY.edge);
  const prepared = sharp(input, {
    ...(work.conversion === 'tiff' ? { page: work.page, pages: 1 } : {}),
    limitInputPixels: MEDIA_POLICY.pixels,
  })
    .autoOrient()
    .resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true });
  const jpeg = work.conversion !== 'svg' && (await prepared.clone().stats()).isOpaque;
  const result = await (jpeg ? prepared.jpeg({ quality: edge < MEDIA_POLICY.edge ? 80 : 90 }) : prepared.png()).toFile(
    work.output,
  );
  if (result.size > MEDIA_POLICY.imageOutput) throw Error('preview-output-limit');
  return {
    mimeType: jpeg ? 'image/jpeg' : 'image/png',
    pages,
    page: work.page,
    width: result.width,
    height: result.height,
    limited: Math.max(width, height) > edge,
  };
}
/** A saved emoji image is at most this large (src/main/storage/slackEmojiStore.ts verified it at publish). */
const STILL_INPUT_BYTES = 2 * 1024 * 1024;
/**
 * The first frame of an animated emoji as a PNG, written beside it with an atomic rename. The input is a file main
 * already verified; it is read through a descriptor that follows no link, and decoded as PNG, GIF, JPEG or WebP only.
 */
async function still(work: Extract<MediaWork, { type: 'still' }>): Promise<'still'> {
  const file = await open(work.input, constants.O_RDONLY | constants.O_NOFOLLOW);
  let bytes: Buffer;
  try {
    const info = await file.stat();
    if (!info.isFile()) throw Error('preview-format-mismatch');
    if (info.size > STILL_INPUT_BYTES) throw Error('preview-input-limit');
    bytes = await file.readFile();
  } finally {
    await file.close();
  }
  const metadata = await sharp(bytes, { limitInputPixels: MEDIA_POLICY.pixels }).metadata();
  if (!['jpeg', 'png', 'gif', 'webp'].includes(metadata.format ?? '')) throw Error('preview-format-mismatch');
  checkPixels(metadata.width, metadata.height);
  const part = `${work.output}.part`;
  try {
    // Without `animated`, sharp reads the first frame only.
    await sharp(bytes, { limitInputPixels: MEDIA_POLICY.pixels }).png().toFile(part);
    await rename(part, work.output);
  } catch (e) {
    await rm(part, { force: true });
    throw e;
  }
  return 'still';
}
export async function performMediaWork(work: MediaWork): Promise<MediaWorkerValue> {
  if (work.type === 'image') return image(work);
  if (work.type === 'still') return still(work);
  const opened = await openSourceFile(work.original.root, work.original.account, work.original.relative, {
    size: work.original.identity.size,
    device: work.original.identity.device,
    inode: work.original.identity.inode,
    mtimeMs: work.original.identity.mtimeMs,
  });
  try {
    if (work.type === 'recognize') {
      const bytes = Buffer.alloc(SOURCE_PREVIEW_HEADER_BYTES),
        read = await opened.file.read(bytes, 0, bytes.length, 0);
      const recognized = await sourcePreviewHeaderMime(bytes.subarray(0, read.bytesRead));
      const declared = sourcePreviewType(work.mime, work.uti, recognized);
      const generic = !work.mime || work.mime.split(';')[0]?.trim().toLowerCase() === 'application/octet-stream';
      if (!generic && !declared) return null;
      let actual = sourcePreviewType(null, null, recognized);
      if (!actual && opened.identity.size <= MEDIA_POLICY.svgInput) {
        const xml = await opened.file.readFile();
        try {
          staticSvgEvidence(xml);
          actual = sourcePreviewType(null, null, 'image/svg+xml');
        } catch {
          /* unsupported generic data */
        }
      }
      if (actual?.conversion === 'svg') return generic || declared?.conversion === 'svg' ? actual : null;
      if (actual && declared && actual.kind !== declared.kind) return null;
      return actual ?? null;
    }
    if (opened.identity.size > work.limit) throw Error('preview-input-limit');
    if (work.type === 'verify') {
      const hash = createHash('sha256');
      let count = 0;
      for await (const chunk of opened.file.createReadStream({
        autoClose: false,
        start: 0,
        highWaterMark: 64 * 1024,
      })) {
        count += (chunk as Buffer).length;
        if (count > work.limit) throw Error('preview-input-limit');
        hash.update(chunk as Buffer);
      }
      const after = await opened.file.stat();
      if (
        count !== opened.identity.size ||
        after.size !== opened.identity.size ||
        after.mtimeMs !== opened.identity.mtimeMs ||
        hash.digest('hex') !== work.original.digest
      )
        throw Error('media-file-changed');
      return work.original.digest;
    }
    const digest = createHash('sha256');
    let bytes = 0;
    const bounded = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > work.limit) {
          callback(Error('preview-input-limit'));
          return;
        }
        digest.update(chunk);
        callback(null, chunk);
      },
    });
    const input = join(work.directory, 'input');
    await pipeline(
      opened.file.createReadStream({ autoClose: false, start: 0, highWaterMark: 64 * 1024 }),
      bounded,
      createWriteStream(input, { flags: 'wx', mode: 0o600 }),
    );
    const after = await opened.file.stat();
    if (
      bytes !== opened.identity.size ||
      after.mtimeMs !== opened.identity.mtimeMs ||
      after.size !== opened.identity.size ||
      digest.digest('hex') !== work.original.digest
    )
      throw Error('media-file-changed');
    return input;
  } finally {
    await opened.file.close();
  }
}
interface ParentPort {
  on(event: 'message', callback: (event: { data: MediaWorkerRequest }) => void): void;
  postMessage(reply: MediaWorkerReply): void;
}
const port = (process as NodeJS.Process & { parentPort?: ParentPort }).parentPort;
if (port) {
  process.on('unhandledRejection', (reason) => {
    console.error('[media-worker] unhandled rejection, exiting:', describeSyncError(reason));
    process.exit(1);
  });
  port.on('message', (event) => {
    const { id, ...work } = event.data;
    void performMediaWork(work).then(
      (value) => port.postMessage({ id, type: 'result', value }),
      (error) =>
        port.postMessage({
          id,
          type: 'error',
          code: /^(preview|media)-[a-z-]{1,60}$/.test(error?.message) ? error.message : 'preview-failed',
        }),
    );
  });
}
