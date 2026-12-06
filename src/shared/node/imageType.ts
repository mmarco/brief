/**
 * The type of image bytes by their signature. Shared by the email image cache (src/main/emailOriginal) and the Slack
 * emoji store (src/main/storage/slackEmojiStore.ts). A caller checks the answer against the types it accepts: this
 * function also names SVG and other types that some callers refuse.
 */
const startsWith = (bytes: Buffer, ...signature: number[]): boolean => signature.every((b, i) => bytes[i] === b);

/** The image type of these bytes by their signature, or null. The server's Content-Type is never trusted. */
export function sniffImageType(bytes: Buffer): string | null {
  if (startsWith(bytes, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (startsWith(bytes, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (bytes.subarray(0, 6).toString('latin1') === 'GIF87a' || bytes.subarray(0, 6).toString('latin1') === 'GIF89a')
    return 'image/gif';
  if (bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP')
    return 'image/webp';
  const brand = bytes.subarray(4, 12).toString('latin1');
  if (brand === 'ftypavif' || brand === 'ftypavis') return 'image/avif';
  if (startsWith(bytes, 0x42, 0x4d)) return 'image/bmp';
  if (startsWith(bytes, 0x00, 0x00, 0x01, 0x00)) return 'image/x-icon';
  const head = bytes.subarray(0, 512).toString('utf8').replace(/^﻿/, '').trimStart();
  if (/^(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head))
    return 'image/svg+xml';
  return null;
}
