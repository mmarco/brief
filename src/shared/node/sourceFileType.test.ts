import { expect, it } from 'vitest';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  readSourceFileHeader,
  sourceFileHeaderExtension,
  sourcePreviewType,
  sourcePreviewHeaderMime,
  sourceNativeHeaderCompatible,
} from './sourceFileType';
it('requires bounded native binary evidence even when source MIME claims an image, audio or video', async () => {
  for (const [mime, name] of [
    ['image/png', 'photo.png'],
    ['image/jpeg', 'photo.jpg'],
    ['video/mp4', 'formats/clip.mp4'],
    ['audio/mp4', 'formats/tone.m4a'],
    ['audio/ogg', 'formats/tone.ogg'],
  ] as const) {
    const candidate = sourcePreviewType(mime, null)!;
    const header = await readFile(join('src/connectors/testing/media', name));
    expect(sourceNativeHeaderCompatible(candidate, await sourcePreviewHeaderMime(header))).toBe(true);
    expect(sourceNativeHeaderCompatible(candidate, undefined)).toBe(false);
    expect(sourceNativeHeaderCompatible(candidate, 'image/svg+xml')).toBe(false);
    expect(sourceNativeHeaderCompatible(candidate, 'text/html')).toBe(false);
    expect(sourceNativeHeaderCompatible(candidate, 'application/pdf')).toBe(false);
  }
});
it('recognizes supported headers and refuses truncation and unknown payloads', async () => {
  const png = Buffer.alloc(64);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
  png.writeUInt32BE(13, 8);
  png.write('IHDR', 12);
  png.writeUInt32BE(180, 16);
  png.writeUInt32BE(180, 20);
  const jpg = Buffer.from([255, 216, 255, 224, 0, 16, 74, 70, 73, 70]);
  const ico = Buffer.alloc(22);
  ico.writeUInt16LE(1, 2);
  ico.writeUInt16LE(1, 4);
  ico.writeUInt32LE(100, 14);
  ico.writeUInt32LE(22, 18);
  for (const [b, ext] of [
    [png, 'png'],
    [jpg, 'jpg'],
    [ico, 'ico'],
  ] as const) {
    expect(sourceFileHeaderExtension(b)).toBe(ext);
    expect(sourceFileHeaderExtension(b.subarray(0, 4))).toBeUndefined();
  }
  expect(sourceFileHeaderExtension(Buffer.from('not a known image'))).toBeUndefined();
  const dir = await mkdtemp(join(tmpdir(), 'brief-header-'));
  try {
    const file = join(dir, 'payload');
    const bytes = Buffer.concat([png, Buffer.alloc(10000)]);
    await writeFile(file, bytes);
    expect(await readSourceFileHeader(file)).toBe('png');
    expect(await readFile(file)).toEqual(bytes);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it('keeps format evidence independent from names, source metadata and decoder delivery', async () => {
  expect(sourcePreviewType('text/html', 'public.heic', 'image/heic')).toBeNull();
  expect(sourcePreviewType('application/zip', null, 'application/pdf')).toBeNull();
  expect(sourcePreviewType(' IMAGE/HEIC; name=misleading.png ', null)).toMatchObject({
    kind: 'image',
    conversion: 'heif',
  });
  expect(sourcePreviewType('application/octet-stream', 'public.tiff')).toMatchObject({ conversion: 'tiff' });
  expect(sourcePreviewType(null, 'public.mp3')).toMatchObject({ kind: 'audio', mimeType: 'audio/mpeg' });
  expect(sourcePreviewType(null, null, 'application/pdf')).toMatchObject({ kind: 'pdf' });
  expect(sourcePreviewType('image/svg+xml', null)).toMatchObject({ conversion: 'svg' });
  expect(sourcePreviewType('video/x-matroska', null)).toMatchObject({ conversion: 'av' });
  expect(sourcePreviewType(null, null)).toBeNull();
  expect(await sourcePreviewHeaderMime(Buffer.from('%PDF-1.7\n'))).toBe('application/pdf');
  expect(await sourcePreviewHeaderMime(Buffer.from('<html><svg/></html>'))).toBeUndefined();
  expect(await sourcePreviewHeaderMime(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeUndefined();
  expect(await sourcePreviewHeaderMime(Buffer.from([0xff, 0xd8]))).toBeUndefined();
  const header = Buffer.alloc(4300);
  Buffer.from('%PDF-1.7').copy(header, 4200);
  expect(await sourcePreviewHeaderMime(header)).toBeUndefined();
});
it('uses bounded real format evidence from the generated corpus', async () => {
  for (const [name, kind, conversion] of [
    ['photo.heic', 'image', 'heif'],
    ['primary-images.heif', 'image', 'heif'],
    ['pages.tiff', 'image', 'tiff'],
    ['document.pdf', 'pdf', 'native'],
    ['tone.mp3', 'audio', 'native'],
    ['tone.m4a', 'audio', 'native'],
    ['tone.aac', 'audio', 'native'],
    ['tone.ogg', 'audio', 'native'],
    ['tone.wav', 'audio', 'native'],
    ['tone.flac', 'audio', 'native'],
    ['clip.avi', 'video', 'av'],
    ['clip.mkv', 'video', 'av'],
    ['clip.wmv', 'video', 'av'],
    ['clip.flv', 'video', 'av'],
    ['clip.mpeg', 'video', 'av'],
    ['clip.3gp', 'video', 'av'],
  ] as const) {
    const bytes = await readFile(join('src/connectors/testing/media/formats', name)),
      mime = await sourcePreviewHeaderMime(bytes);
    expect(sourcePreviewType('application/octet-stream', null, mime), name).toMatchObject({ kind, conversion });
    expect(sourcePreviewType('text/plain', null, mime), name).toBeNull();
  }
});

// Value: protects=UAT R02-p and the content-inspection delta "Inert active files": HTML, plain text and a shell
// command (an octet stream with no recognised header) gain no viewer, whatever MIME the source reports; fails_when=a
// type outside the allowlist is admitted to a decoder; why_new=complete-uat-ws07 task 2.5
it('admits no inert or active document type to the media viewer', () => {
  for (const mime of ['text/html', 'text/plain', 'application/octet-stream', 'application/x-sh', 'text/x-shellscript'])
    expect(sourcePreviewType(mime, null), mime).toBeNull();
  expect(sourcePreviewType('application/pdf', null)?.kind).toBe('pdf');
});
