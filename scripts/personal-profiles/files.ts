/**
 * The files of the personal fixture (add-personal-test-profiles design D7): each kept file is replaced by a generated
 * file. No byte of the source file goes into the result; the source gives only its type, its size, its pixel size
 * (read with sharp, the reader of src/main/workers/media-worker.ts) and its page count.
 *
 * - PNG, JPEG and GIF: a one-colour image of the same pixel size, made with sharp (a dependency of the app). Its size
 *   is padded to the source size with a text chunk (PNG), comment segments (JPEG) or a comment extension (GIF).
 * - PDF: a hand-written PDF with the same page count, padded with an unreferenced stream.
 * - Plain text, Markdown, CSV, JSON, HTML, SVG, calendar (.ics) and contact (.vcf) files: generated text of the same
 *   length in bytes, with the file's own structure.
 * - Any other type: a file of the same length that starts with the known header of its type (MAGIC), else with no
 *   header, filled with keyed pseudo-random bytes.
 * The text of generated files comes from a keyed stream seeded by the file name and size, so one build gives one file.
 */
import sharp from 'sharp';
import { inflateSync } from 'node:zlib';
import { syllableWord, type KeyedStream, type Pseudonymizer } from './pseudonym';

export interface GeneratedFile {
  bytes: Buffer;
  mediaType: string;
}

/** The size class of a file: the power of two below its size in bytes. */
export function sizeClass(bytes: number): number {
  return bytes <= 1 ? 0 : Math.floor(Math.log2(bytes));
}

type Kind = 'png' | 'jpeg' | 'gif' | 'pdf' | 'text' | 'markdown' | 'csv' | 'json' | 'html' | 'svg' | 'ics' | 'vcf';

const BY_EXTENSION: Record<string, [Kind, string]> = {
  png: ['png', 'image/png'],
  jpg: ['jpeg', 'image/jpeg'],
  jpeg: ['jpeg', 'image/jpeg'],
  jpe: ['jpeg', 'image/jpeg'],
  jfif: ['jpeg', 'image/jpeg'],
  gif: ['gif', 'image/gif'],
  pdf: ['pdf', 'application/pdf'],
  txt: ['text', 'text/plain'],
  text: ['text', 'text/plain'],
  log: ['text', 'text/plain'],
  md: ['markdown', 'text/markdown'],
  markdown: ['markdown', 'text/markdown'],
  csv: ['csv', 'text/csv'],
  tsv: ['csv', 'text/tab-separated-values'],
  json: ['json', 'application/json'],
  html: ['html', 'text/html'],
  htm: ['html', 'text/html'],
  svg: ['svg', 'image/svg+xml'],
  ics: ['ics', 'text/calendar'],
  ical: ['ics', 'text/calendar'],
  vcf: ['vcf', 'text/vcard'],
  vcard: ['vcf', 'text/vcard'],
};
const BY_MAGIC: Record<string, Kind> = { png: 'png', jpg: 'jpeg', gif: 'gif', pdf: 'pdf' };

/** Known headers of other types, by file-type extension or file name extension. */
const MAGIC: Record<string, (length: number) => Buffer> = {
  zip: () => Buffer.from('504b0304', 'hex'),
  gz: () => Buffer.from('1f8b08', 'hex'),
  '7z': () => Buffer.from('377abcaf271c', 'hex'),
  rar: () => Buffer.from('526172211a0700', 'hex'),
  bmp: () => Buffer.from('424d', 'hex'),
  tif: () => Buffer.from('49492a00', 'hex'),
  webp: (n) => riff(n, 'WEBP'),
  wav: (n) => riff(n, 'WAVE'),
  avi: (n) => riff(n, 'AVI '),
  mp3: () => Buffer.from('494433', 'hex'),
  ogg: () => Buffer.from('OggS', 'latin1'),
  flac: () => Buffer.from('fLaC', 'latin1'),
  mp4: () => ftyp('isom'),
  m4a: () => ftyp('M4A '),
  mov: () => ftyp('qt  '),
  heic: () => ftyp('heic'),
  cfb: () => Buffer.from('d0cf11e0a1b11ae1', 'hex'),
  rtf: () => Buffer.from('{\\rtf1', 'latin1'),
  ico: () => Buffer.from('00000100', 'hex'),
  psd: () => Buffer.from('8BPS', 'latin1'),
  sqlite: () => Buffer.from('SQLite format 3\u0000', 'latin1'),
};
const MAGIC_ALIASES: Record<string, string> = {
  docx: 'zip',
  xlsx: 'zip',
  pptx: 'zip',
  odt: 'zip',
  ods: 'zip',
  odp: 'zip',
  epub: 'zip',
  pages: 'zip',
  numbers: 'zip',
  key: 'zip',
  tiff: 'tif',
  m4v: 'mp4',
  heif: 'heic',
  doc: 'cfb',
  xls: 'cfb',
  ppt: 'cfb',
  msg: 'cfb',
  db: 'sqlite',
};
function riff(length: number, form: string): Buffer {
  const out = Buffer.alloc(12);
  out.write('RIFF', 0, 'latin1');
  out.writeUInt32LE(Math.max(0, length - 8), 4);
  out.write(form, 8, 'latin1');
  return out;
}
function ftyp(brand: string): Buffer {
  const out = Buffer.alloc(16);
  out.writeUInt32BE(16, 0);
  out.write('ftyp', 4, 'latin1');
  out.write(brand, 8, 'latin1');
  return out;
}

async function detect(source: Buffer): Promise<{ ext: string; mime: string } | undefined> {
  try {
    const { fileTypeFromBuffer } = await import('file-type');
    return await fileTypeFromBuffer(source.subarray(0, 4100));
  } catch {
    return undefined;
  }
}

/** The text that fills generated files: syllable words and spaces, exactly `length` ASCII bytes. */
function words(stream: KeyedStream, length: number, lineLength = 0): string {
  let out = '';
  let line = 0;
  while (out.length < length) {
    const room = length - out.length;
    if (lineLength > 0 && line >= lineLength && room > 1) {
      out += '\n';
      line = 0;
      continue;
    }
    const word = syllableWord(stream, Math.min(room, 2 + stream.below(8)));
    const sep = out.length + word.length < length && line > 0 ? ' ' : '';
    if (sep && out.length + word.length + 1 > length) {
      out += word.slice(0, room);
      break;
    }
    out += sep + word;
    line += sep.length + word.length;
  }
  return out.slice(0, length);
}

/** `head` + filler + `tail`, exactly `length` bytes when the frame fits. */
function framed(head: string, tail: string, length: number, fill: (n: number) => string): Buffer {
  const room = length - Buffer.byteLength(head) - Buffer.byteLength(tail);
  return Buffer.from(head + (room > 0 ? fill(room) : '') + tail);
}

/** Calendar and contact lines of at most 75 bytes; filler lines carry the length, the first one the remainder. */
function folded(head: string[], tail: string[], length: number, field: string, stream: KeyedStream): Buffer {
  const base = [...head, `${field}:`, ...tail].map((line) => `${line}\r\n`).join('');
  let room = length - Buffer.byteLength(base);
  const filler: string[] = [];
  while (room > 60) {
    const n = Math.min(73 - field.length - 1, room - 2 - field.length - 1 - 1);
    if (n <= 0) break;
    filler.push(`${field}:${words(stream, n)}`);
    room -= field.length + 1 + n + 2;
  }
  const first = `${field}:${room > 0 ? words(stream, Math.min(room, 74 - field.length)) : ''}`;
  return Buffer.from([...head, first, ...filler, ...tail].map((line) => `${line}\r\n`).join(''));
}

function textFile(kind: Kind, length: number, stream: KeyedStream, width: number, height: number): Buffer {
  switch (kind) {
    case 'markdown':
      return framed('# Fixture\n\n', '\n', length, (n) => words(stream, n, 72));
    case 'csv':
      return framed('name,value\n', '\n', length, (n) => words(stream, n, 40).replace(/ /g, ','));
    case 'json':
      return framed('{"note":"', '"}', length, (n) => words(stream, n));
    case 'html':
      return framed('<!DOCTYPE html>\n<html><body><p>', '</p></body></html>\n', length, (n) => words(stream, n, 72));
    case 'svg':
      return framed(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><!--`,
        '--></svg>\n',
        length,
        (n) => words(stream, n),
      );
    case 'ics':
      return folded(
        [
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          'PRODID:-//Brief//Personal fixture//EN',
          'BEGIN:VEVENT',
          `UID:${syllableWord(stream, 12)}@example.invalid`,
          'DTSTAMP:20200106T090000Z',
          'DTSTART:20200106T090000Z',
          'DTEND:20200106T100000Z',
        ],
        ['END:VEVENT', 'END:VCALENDAR'],
        length,
        'COMMENT',
        stream,
      );
    case 'vcf': {
      const first = syllableWord(stream, 5);
      const last = syllableWord(stream, 7);
      const name = `${first[0]!.toUpperCase()}${first.slice(1)} ${last[0]!.toUpperCase()}${last.slice(1)}`;
      return folded(
        ['BEGIN:VCARD', 'VERSION:3.0', `FN:${name}`, `N:${name.split(' ')[1]};${name.split(' ')[0]};;;`],
        [`EMAIL:${first}.${last}@example.com`, 'TEL:+12025550100', 'END:VCARD'],
        length,
        'NOTE',
        stream,
      );
    }
    default:
      return Buffer.from(words(stream, length, 72));
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Images.

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();
function crc32(bytes: Buffer): number {
  let c = -1;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/** The word of the filler text that brings a generated image to the size of its source. */
export const FILLER_WORD = 'fixture';
const fillerText = (n: number): Buffer =>
  Buffer.from(`${FILLER_WORD} `.repeat(Math.ceil(n / (FILLER_WORD.length + 1)) + 1).slice(0, n), 'latin1');

/** A PNG `tEXt` chunk before IEND brings the image to `target` bytes. */
function padPng(png: Buffer, target: number): Buffer {
  const pad = target - png.length;
  if (pad < 20) return png;
  const data = Buffer.concat([Buffer.from('Comment\u0000', 'latin1'), fillerText(pad - 20)]);
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write('tEXt', 4, 'latin1');
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length);
  const end = png.length - 12;
  return Buffer.concat([png.subarray(0, end), chunk, png.subarray(end)]);
}

/** JPEG comment segments after SOI bring the image to `target` bytes. */
function padJpeg(jpeg: Buffer, target: number): Buffer {
  let room = target - jpeg.length;
  const segments: Buffer[] = [];
  while (room >= 4) {
    let size = Math.min(65533, room - 4);
    if (room - 4 - size > 0 && room - 4 - size < 4) size -= 4;
    const segment = Buffer.alloc(4 + size);
    segment[0] = 0xff;
    segment[1] = 0xfe;
    segment.writeUInt16BE(size + 2, 2);
    fillerText(size).copy(segment, 4);
    segments.push(segment);
    room -= size + 4;
  }
  return Buffer.concat([jpeg.subarray(0, 2), ...segments, jpeg.subarray(2)]);
}

/** A GIF comment extension before the trailer brings the image to `target` bytes. */
function padGif(gif: Buffer, target: number): Buffer {
  const room = target - gif.length;
  if (room < 4) return gif;
  // 3 bytes of frame (0x21 0xFE ... 0x00) and one length byte per block of at most 255 bytes.
  let size = room - 3 - Math.ceil((room - 3) / 256);
  while (size > 0 && 3 + size + Math.ceil(size / 255) > room) size--;
  const blocks: Buffer[] = [Buffer.from([0x21, 0xfe])];
  const text = fillerText(size);
  for (let at = 0; at < size; at += 255) {
    const part = text.subarray(at, Math.min(size, at + 255));
    blocks.push(Buffer.from([part.length]), part);
  }
  blocks.push(Buffer.from([0x00]));
  return Buffer.concat([gif.subarray(0, gif.length - 1), ...blocks, gif.subarray(gif.length - 1)]);
}

async function image(kind: 'png' | 'jpeg' | 'gif', source: Buffer, stream: KeyedStream): Promise<Buffer> {
  let width = 64;
  let height = 64;
  try {
    const meta = await sharp(source).metadata();
    if (meta.width && meta.height) [width, height] = [meta.width, meta.height];
  } catch {
    // An unreadable source gets the default size.
  }
  const background = { r: 64 + stream.below(128), g: 64 + stream.below(128), b: 64 + stream.below(128) };
  const canvas = sharp({ create: { width, height, channels: 3, background } });
  if (kind === 'png') return padPng(await canvas.png({ compressionLevel: 9 }).toBuffer(), source.length);
  if (kind === 'jpeg') return padJpeg(await canvas.jpeg({ quality: 37 }).toBuffer(), source.length);
  return padGif(await canvas.gif().toBuffer(), source.length);
}

// ---------------------------------------------------------------------------------------------------------------
// PDF.

/**
 * The page count of a PDF: the largest `/Count` of a `/Type /Pages` node, in the file and in its object streams;
 * else the number of `/Type /Page` objects; at least 1.
 */
export function pdfPageCount(bytes: Buffer): number {
  const texts = [bytes.toString('latin1')];
  const main = texts[0]!;
  for (const m of main.matchAll(/\/Type\s*\/ObjStm/g)) {
    const start = main.indexOf('stream', m.index);
    if (start < 0) continue;
    const body = main.indexOf('\n', start) + 1;
    const end = main.indexOf('endstream', body);
    if (body <= 0 || end < 0) continue;
    try {
      texts.push(inflateSync(Buffer.from(main.slice(body, end), 'latin1')).toString('latin1'));
    } catch {
      // A stream that does not inflate holds no page tree.
    }
  }
  let count = 0;
  let pages = 0;
  for (const text of texts) {
    for (const m of text.matchAll(/\/Type\s*\/Pages\b/g)) {
      const window = text.slice(Math.max(0, m.index - 300), m.index + 300);
      for (const c of window.matchAll(/\/Count\s+(\d+)/g)) count = Math.max(count, Number(c[1]));
    }
    pages += [...text.matchAll(/\/Type\s*\/Page(?!s)\b/g)].length;
  }
  return Math.max(1, count || pages);
}

function pdf(pages: number, target: number, stream: KeyedStream): Buffer {
  const build = (fillerLength: number): Buffer => {
    const objects: string[] = [];
    const pageIds = Array.from({ length: pages }, (_, i) => 4 + i * 2);
    objects.push('<< /Type /Catalog /Pages 2 0 R >>');
    objects.push(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages} >>`);
    objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
    for (let i = 0; i < pages; i++) {
      const content = `BT /F1 18 Tf 72 720 Td (${syllableWord(stream, 8)} ${i + 1}) Tj ET`;
      objects.push(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
      );
      objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    }
    objects.push(`<< /Length ${fillerLength} >>\nstream\n${'%'.repeat(fillerLength)}\nendstream`);
    let out = '%PDF-1.4\n%âãÏÓ\n';
    const offsets: number[] = [];
    objects.forEach((body, i) => {
      offsets.push(out.length);
      out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = out.length;
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
    out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  };
  const first = build(0);
  const extra = target - first.length;
  if (extra <= 0) return first;
  // The filler length also changes the digits of its /Length and of later offsets: settle in a few rounds.
  let length = extra;
  for (let round = 0; round < 4; round++) {
    const made = build(length);
    if (made.length === target) return made;
    length = Math.max(0, length + target - made.length);
  }
  return build(length);
}

// ---------------------------------------------------------------------------------------------------------------
// The step.

/** A generated file for `source`, named `name` (only its extension is read). */
export async function generateFile(source: Buffer, name: string, pseudonyms: Pseudonymizer): Promise<GeneratedFile> {
  const ext = /\.([A-Za-z0-9]{1,8})$/.exec(name)?.[1]?.toLowerCase() ?? '';
  const stream = pseudonyms.stream('file', `${ext}\u0000${source.length}\u0000${name}`);
  const magic = await detect(source);
  const kind = (magic && BY_MAGIC[magic.ext]) ?? BY_EXTENSION[ext]?.[0];
  const mediaType = (magic && BY_MAGIC[magic.ext] ? magic.mime : BY_EXTENSION[ext]?.[1]) ?? magic?.mime;
  if (kind === 'png' || kind === 'jpeg' || kind === 'gif')
    return { bytes: await image(kind, source, stream), mediaType: mediaType ?? `image/${kind}` };
  if (kind === 'pdf') return { bytes: pdf(pdfPageCount(source), source.length, stream), mediaType: 'application/pdf' };
  if (kind) {
    let width = 64;
    let height = 64;
    if (kind === 'svg')
      try {
        const meta = await sharp(source).metadata();
        if (meta.width && meta.height) [width, height] = [meta.width, meta.height];
      } catch {
        // An unreadable SVG gets the default size.
      }
    return { bytes: textFile(kind, source.length, stream, width, height), mediaType: mediaType ?? 'text/plain' };
  }
  // Any other type: the same length, the known header of its type, keyed filler.
  const headerOf = MAGIC[magic?.ext ?? ''] ?? MAGIC[MAGIC_ALIASES[ext] ?? ext];
  const header = headerOf ? headerOf(source.length).subarray(0, source.length) : Buffer.alloc(0);
  const bytes = Buffer.alloc(source.length);
  header.copy(bytes);
  for (let i = header.length; i < bytes.length; i++) bytes[i] = stream.byte();
  return { bytes, mediaType: magic?.mime ?? 'application/octet-stream' };
}
