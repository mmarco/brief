/** Versioned display budgets; originals and connector acquisition use their own policy. */
export const MEDIA_POLICY = {
  version: 'reader-media-r1',
  imageInput: 100 * 1024 * 1024,
  svgInput: 10 * 1024 * 1024,
  pixels: 64_000_000,
  pages: 100,
  edge: 4096,
  imageOutput: 32 * 1024 * 1024,
  avInput: 1024 * 1024 * 1024,
  duration: 3600,
  avOutput: 512 * 1024 * 1024,
  cache: 2 * 1024 * 1024 * 1024,
  memory: 1024 * 1024 * 1024,
  threads: 2,
  queue: 8,
  probeMs: 10_000,
  imageMs: 30_000,
  remuxMs: 30_000,
  transcodeMs: 180_000,
  pdfInput: 256 * 1024 * 1024,
  // A Contact conversation's thumbnails (D106): small, low priority, their own queue.
  thumbnailEdge: 320,
  thumbnailQueue: 40,
} as const;
export function checkPixels(width: number | undefined, height: number | undefined): void {
  if (
    !width ||
    !height ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width * height > MEDIA_POLICY.pixels
  )
    throw Error('preview-pixel-limit');
}
export function checkPages(pages: number): void {
  if (!Number.isSafeInteger(pages) || pages < 1 || pages > MEDIA_POLICY.pages) throw Error('preview-page-limit');
}
