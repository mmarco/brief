import { parentPort, workerData } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { dirname, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';

const require = createRequire(import.meta.url);
const job = workerData as { task: string; bytes: Uint8Array; page?: number; model: string } | null;
const MAX_PIXELS = 64_000_000;
export async function prepareRaster(bytes: Uint8Array, page: number) {
  const input = sharp(bytes, { page: page - 1, pages: 1, limitInputPixels: MAX_PIXELS });
  const meta = await input.metadata();
  const count = meta.pages ?? 1;
  if (count > 100 || page > count) throw Error('invalid-page');
  const jpeg = await input
    .autoOrient()
    .resize({ width: 1536, height: 1536, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 92 })
    .toBuffer();
  return { pageCount: count, nativeText: '', jpeg };
}
export async function preparePdf(
  bytes: Uint8Array,
  pageNumber: number,
  extracted?: (data: { pageCount: number; nativeText: string }) => Promise<void>,
) {
  const canvas = await import('@napi-rs/canvas');
  Object.assign(globalThis, { DOMMatrix: canvas.DOMMatrix, ImageData: canvas.ImageData, Path2D: canvas.Path2D });
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  // Electron utility processes have no document. PDF.js still selects its DOM
  // defaults there, including for temporary surfaces used by embedded images.
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(require.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs')).href;
  type Surface = { canvas: import('@napi-rs/canvas').Canvas };
  function checkSize(width: number, height: number) {
    if (!(width > 0 && height > 0 && width * height <= MAX_PIXELS)) throw Error('media-pixel-limit');
  }
  class CanvasFactory {
    create(width: number, height: number) {
      checkSize(width, height);
      const surface = canvas.createCanvas(width, height);
      return { canvas: surface, context: surface.getContext('2d') };
    }
    reset(surface: Surface, width: number, height: number) {
      checkSize(width, height);
      surface.canvas.width = width;
      surface.canvas.height = height;
    }
    destroy(surface: Surface) {
      surface.canvas.width = 0;
      surface.canvas.height = 0;
      Object.assign(surface, { canvas: null, context: null });
    }
  }
  const standardFontDataUrl = pathToFileURL(
    `${resolve(dirname(require.resolve('pdfjs-dist/legacy/build/pdf.mjs')), '../../standard_fonts')}${sep}`,
  ).href;
  const doc = await pdfjs.getDocument({
    CanvasFactory,
    data: new Uint8Array(bytes),
    standardFontDataUrl,
    useSystemFonts: true,
    disableFontFace: true,
    isEvalSupported: false,
  }).promise;
  let nativeText = '';
  try {
    if (pageNumber > doc.numPages) throw Error('invalid-page');
    const page = await doc.getPage(pageNumber);
    const content = await page.getTextContent().catch(() => ({ items: [] }));
    nativeText = content.items
      .map((item) => ('str' in item ? item.str : ''))
      .join(' ')
      .trim();
    await extracted?.({ pageCount: doc.numPages, nativeText });
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(2.5, 1536 / Math.max(base.width, base.height));
    const viewport = page.getViewport({ scale });
    if (viewport.width * viewport.height > MAX_PIXELS) throw Error('media-pixel-limit');
    const surface = canvas.createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const context = surface.getContext('2d');
    await page.render({ canvasContext: context as never, canvas: surface as never, viewport }).promise;
    return { pageCount: doc.numPages, nativeText, jpeg: surface.toBuffer('image/jpeg') };
  } catch {
    // The container is readable. Preserve the page count to continue with later pages.
    return { pageCount: doc.numPages, nativeText, jpeg: new Uint8Array() };
  } finally {
    await doc.destroy();
  }
}
export async function recognizeOcr(bytes: Uint8Array): Promise<string> {
  const { createWorker } = await import('tesseract.js');
  const dataPath = dirname(require.resolve('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz'));
  const worker = await createWorker('eng', 1, { langPath: dataPath, cacheMethod: 'none', gzip: true });
  try {
    return (await worker.recognize(Buffer.from(bytes))).data.text.trim();
  } finally {
    await worker.terminate();
  }
}
async function vision(bytes: Uint8Array, model: string): Promise<number[]> {
  const ort = await import('onnxruntime-node');
  const raw = await sharp(bytes, { limitInputPixels: MAX_PIXELS })
    .autoOrient()
    .resize(224, 224, { fit: 'fill', kernel: 'cubic' })
    .removeAlpha()
    .raw()
    .toBuffer();
  const means = [0.48145466, 0.4578275, 0.40821073],
    std = [0.26862954, 0.26130258, 0.27577711];
  const pixels = new Float32Array(3 * 224 * 224);
  for (let i = 0; i < 224 * 224; i++)
    for (let c = 0; c < 3; c++) pixels[c * 224 * 224 + i] = (raw[i * 3 + c]! / 255 - means[c]!) / std[c]!;
  const session = await ort.InferenceSession.create(model, { executionProviders: ['cpu'], intraOpNumThreads: 2 });
  const output = await session.run({ pixel_values: new ort.Tensor('float32', pixels, [1, 3, 224, 224]) });
  const tensor = output.last_hidden_state;
  if (!tensor || tensor.dims.at(-1) !== 768) throw Error('vision-output-shape');
  const values = Array.from((tensor.data as Float32Array).slice(0, 768));
  const norm = Math.hypot(...values);
  if (!Number.isFinite(norm) || norm === 0) throw Error('vision-output-invalid');
  return values.map((value) => value / norm);
}
if (process.parentPort && !parentPort) {
  const port = process.parentPort;
  port.once('message', async ({ data }: { data: { bytes: Uint8Array; page: number } }) => {
    try {
      // Wait for main to retain the text before entering the native renderer.
      const value = await preparePdf(
        data.bytes,
        data.page,
        (partial) =>
          new Promise<void>((ready) => {
            port.once('message', () => ready());
            port.postMessage({ partial });
          }),
      );
      port.postMessage({ value });
    } catch {
      port.postMessage({ error: 'file-media-failed' });
    }
  });
} else if (job && parentPort) {
  try {
    const value =
      job.task === 'image'
        ? await prepareRaster(job.bytes, job.page!)
        : job.task === 'ocr'
          ? await recognizeOcr(job.bytes)
          : await vision(job.bytes, job.model);
    parentPort.postMessage({ value });
  } catch (error) {
    parentPort.postMessage({ error: error instanceof Error ? error.message : 'file-media-failed' });
  }
}
