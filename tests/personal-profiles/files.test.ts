/**
 * add-personal-test-profiles task 4.5: files are generated, never scrubbed (design D7). The source files are made in
 * the test (sharp noise images, a pdfkit PDF, made-up text). The generated files are read with the app's own readers
 * where they exist: sharp metadata (src/main/workers/media-worker.ts) and sourcePreviewHeaderMime and
 * sourceFileHeaderExtension (src/shared/node/sourceFileType.ts); else with a parser check here.
 */
import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { unified } from 'unified';
import rehypeParse from 'rehype-parse';
import { describe, expect, it } from 'vitest';
import { sourceFileHeaderExtension, sourcePreviewHeaderMime } from '../../src/shared/node/sourceFileType';
import { generateFile, pdfPageCount, sizeClass } from '../../scripts/personal-profiles/files';
import { Pseudonymizer } from '../../scripts/personal-profiles/pseudonym';

const p = new Pseudonymizer(Buffer.alloc(32, 8));

async function noise(width: number, height: number, format: 'png' | 'jpeg' | 'gif'): Promise<Buffer> {
  const image = sharp(randomBytes(width * height * 3), { raw: { width, height, channels: 3 } });
  return format === 'png'
    ? image.png().toBuffer()
    : format === 'jpeg'
      ? image.jpeg({ quality: 90 }).toBuffer()
      : image.gif().toBuffer();
}

interface PdfKitDocument {
  on(event: 'data' | 'end', listener: (part: Buffer) => void): void;
  addPage(): { text(value: string): void };
  end(): void;
}
/** A real-world PDF from pdfkit (a development dependency without types, hence the untyped import). */
async function pdf(pages: number): Promise<Buffer> {
  const { default: PDFDocument } = (await import('pdfkit' as string)) as {
    default: new (options: object) => PdfKitDocument;
  };
  return new Promise((resolve) => {
    const doc = new PDFDocument({ autoFirstPage: false });
    const parts: Buffer[] = [];
    doc.on('data', (part: Buffer) => parts.push(part));
    doc.on('end', () => resolve(Buffer.concat(parts)));
    for (let n = 0; n < pages; n++) doc.addPage().text(`Quarterly budget page ${n + 1} for Avery Example.`);
    doc.end();
  });
}

/** True when some 64-byte range of `source` is in `result`. */
function sharesRange(source: Buffer, result: Buffer): boolean {
  const windows = new Set<string>();
  for (let i = 0; i + 64 <= source.length; i++) windows.add(source.toString('latin1', i, i + 64));
  for (let i = 0; i + 64 <= result.length; i++) if (windows.has(result.toString('latin1', i, i + 64))) return true;
  return false;
}

const TEXT = 'Quarterly budget notes for Avery Example.\n'.repeat(60);
const HTML = `<!DOCTYPE html><html><body><h1>Quarterly budget</h1>${'<p>Notes for Avery Example.</p>'.repeat(40)}</body></html>`;
const ICS = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Example//Test//EN\r\nBEGIN:VEVENT\r\nUID:meeting-1@example.org\r\nDTSTAMP:20261201T090000Z\r\nDTSTART:20261216T090000Z\r\nSUMMARY:Quarterly budget review with Avery Example\r\n${'DESCRIPTION:Long agenda line for the planning meeting\r\n'.repeat(20)}END:VEVENT\r\nEND:VCALENDAR\r\n`;
const VCF = `BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Avery Example\r\nN:Example;Avery;;;\r\nEMAIL:avery.example@example.org\r\nTEL:+12025550143\r\n${'NOTE:Met at the quarterly budget review\r\n'.repeat(10)}END:VCARD\r\n`;

describe('generateFile', () => {
  it('makes images of the same type, pixel size and size class, read by sharp and the header reader', async () => {
    for (const [format, width, height, name, mime] of [
      ['png', 120, 80, 'Portrait of Avery.png', 'image/png'],
      ['jpeg', 200, 150, 'IMG_0042.JPG', 'image/jpeg'],
      ['gif', 50, 40, 'reaction.gif', 'image/gif'],
    ] as const) {
      const source = await noise(width, height, format);
      const out = await generateFile(source, name, p);
      const meta = await sharp(out.bytes).metadata();
      expect(meta.format, name).toBe(format);
      expect([meta.width, meta.height], name).toEqual([width, height]);
      expect(out.mediaType).toBe(mime);
      expect(sizeClass(out.bytes.length), name).toBe(sizeClass(source.length));
      expect(sharesRange(source, out.bytes), name).toBe(false);
      if (format !== 'gif') expect(sourceFileHeaderExtension(out.bytes)).toBe(format === 'png' ? 'png' : 'jpg');
      else expect(await sourcePreviewHeaderMime(out.bytes)).toBe('image/gif');
      expect((await generateFile(source, name, p)).bytes.equals(out.bytes), name).toBe(true);
    }
  });

  it('makes a PDF with the same page count and size class', async () => {
    const source = await pdf(3);
    expect(pdfPageCount(source)).toBe(3);
    const out = await generateFile(source, 'Budget review.pdf', p);
    expect(await sourcePreviewHeaderMime(out.bytes)).toBe('application/pdf');
    expect(out.mediaType).toBe('application/pdf');
    expect(pdfPageCount(out.bytes)).toBe(3);
    expect(sizeClass(out.bytes.length)).toBe(sizeClass(source.length));
    expect(sharesRange(source, out.bytes)).toBe(false);
    // Parser check: every cross-reference offset points at its object.
    const text = out.bytes.toString('latin1');
    const xref = Number(/startxref\s+(\d+)/.exec(text)![1]);
    expect(text.slice(xref, xref + 4)).toBe('xref');
    const entries = [...text.slice(xref).matchAll(/^(\d{10}) 00000 n/gm)].map((m) => Number(m[1]));
    entries.forEach((offset, i) =>
      expect(text.slice(offset).startsWith(`${i + 1} 0 obj`), `object ${i + 1}`).toBe(true),
    );
  });

  it('makes text, HTML, calendar and contact files of the same length that their parsers read', async () => {
    for (const [source, name, mediaType] of [
      [TEXT, 'notes.txt', 'text/plain'],
      [HTML, 'page.html', 'text/html'],
      [ICS, 'invite.ics', 'text/calendar'],
      [VCF, 'Avery Example.vcf', 'text/vcard'],
    ] as const) {
      const bytes = Buffer.from(source);
      const out = await generateFile(bytes, name, p);
      expect(out.mediaType, name).toBe(mediaType);
      expect(out.bytes.length, name).toBe(bytes.length);
      expect(sharesRange(bytes, out.bytes), name).toBe(false);
      const text = out.bytes.toString('utf8');
      for (const word of ['Quarterly', 'budget', 'Avery', 'Example'])
        expect(text, `${name} ${word}`).not.toContain(word);
      if (name.endsWith('.html')) {
        const tree = unified().use(rehypeParse).parse(text);
        expect(JSON.stringify(tree)).toContain('"tagName":"body"');
      }
      if (name.endsWith('.ics') || name.endsWith('.vcf')) {
        const lines = text.split('\r\n').filter(Boolean);
        const kind = name.endsWith('.ics') ? 'VCALENDAR' : 'VCARD';
        expect(lines[0]).toBe(`BEGIN:${kind}`);
        expect(lines.at(-1)).toBe(`END:${kind}`);
        const begins = lines.filter((line) => line.startsWith('BEGIN:')).length;
        expect(lines.filter((line) => line.startsWith('END:')).length).toBe(begins);
        for (const line of lines) expect(Buffer.byteLength(line), line).toBeLessThanOrEqual(75);
      }
    }
  });

  it('gives an unknown type a same-length file with the known header and no source bytes', async () => {
    const zip = Buffer.concat([Buffer.from('504b0304', 'hex'), randomBytes(5000)]);
    const out = await generateFile(zip, 'Budget.docx', p);
    expect(out.bytes.length).toBe(zip.length);
    expect(out.bytes.subarray(0, 4).toString('hex')).toBe('504b0304');
    expect(sharesRange(zip, out.bytes)).toBe(false);
    const blob = randomBytes(3000);
    const other = await generateFile(blob, 'data.bin', p);
    expect(other.bytes.length).toBe(blob.length);
    expect(sharesRange(blob, other.bytes)).toBe(false);
    expect(other.mediaType).toBe('application/octet-stream');
  });
});
