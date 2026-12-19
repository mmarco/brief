import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import PDFDocument from 'pdfkit';
import { prepareRaster, preparePdf, recognizeOcr } from './file-media-worker';

async function samplePdf(): Promise<Uint8Array> {
  return new Promise((resolve) => {
    const pdf = new PDFDocument();
    const chunks: Buffer[] = [];
    pdf.on('data', (chunk: Buffer) => chunks.push(chunk));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.text('First page evidence');
    pdf.addPage().text('Second page evidence');
    pdf.end();
  });
}

describe('file media worker', () => {
  it('bounds and strips raster metadata', async () => {
    const source = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: '#aabbcc' } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const result = await prepareRaster(source, 1);
    const metadata = await sharp(result.jpeg).metadata();
    expect(result.pageCount).toBe(1);
    expect(metadata.width).toBeLessThanOrEqual(1536);
    expect(metadata.exif).toBeUndefined();
  });

  it('extracts text and renders the selected PDF page', async () => {
    const result = await preparePdf(await samplePdf(), 2);
    expect(result.pageCount).toBe(2);
    expect(result.nativeText).toContain('Second page evidence');
    expect(result.nativeText).not.toContain('First page evidence');
    expect((await sharp(result.jpeg).metadata()).format).toBe('jpeg');
  });

  it('reads English text offline', async () => {
    const { createCanvas } = await import('@napi-rs/canvas');
    const canvas = createCanvas(800, 200);
    const context = canvas.getContext('2d');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, 800, 200);
    context.fillStyle = '#000000';
    context.font = 'bold 72px Arial';
    context.fillText('HELLO OCR', 30, 130);
    expect(await recognizeOcr(canvas.toBuffer('image/jpeg'))).toContain('HELLO OCR');
  });
});
