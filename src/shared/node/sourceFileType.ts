import { openContainedFile } from './fileIdentity';
import { resolve, parse, sep } from 'node:path';
/** Narrow format evidence, never a decoder or a claim of whole-file validity. */
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
export const SOURCE_FILE_HEADER_BYTES = 64;
export const SOURCE_PREVIEW_HEADER_BYTES = 4100;
export interface SourcePreviewType {
  kind: 'image' | 'video' | 'audio' | 'pdf';
  mimeType: string;
  conversion: 'native' | 'heif' | 'tiff' | 'svg' | 'av';
}
const previewTypes: Record<string, SourcePreviewType['conversion']> = {
  'image/png': 'native',
  'image/jpeg': 'native',
  'image/gif': 'native',
  'image/webp': 'native',
  'image/x-icon': 'native',
  'image/vnd.microsoft.icon': 'native',
  'image/avif': 'native',
  'image/heic': 'heif',
  'image/heif': 'heif',
  'image/heic-sequence': 'heif',
  'image/heif-sequence': 'heif',
  'image/tiff': 'tiff',
  'image/x-tiff': 'tiff',
  'image/svg+xml': 'svg',
  'video/mp4': 'native',
  'video/webm': 'native',
  'video/quicktime': 'native',
  'video/ogg': 'native',
  'video/vnd.avi': 'av',
  'video/matroska': 'av',
  'video/mp1s': 'av',
  'video/mp2p': 'av',
  'video/mp2t': 'av',
  'video/x-msvideo': 'av',
  'video/avi': 'av',
  'video/x-matroska': 'av',
  'video/x-ms-wmv': 'av',
  'video/x-ms-asf': 'av',
  'video/x-flv': 'av',
  'video/mpeg': 'av',
  'video/3gpp': 'av',
  'video/3gpp2': 'av',
  'audio/mpeg': 'native',
  'audio/mp4': 'native',
  'audio/x-m4a': 'native',
  'audio/aac': 'native',
  'audio/ogg': 'native',
  'audio/opus': 'native',
  'audio/wav': 'native',
  'audio/x-wav': 'native',
  'audio/vnd.wave': 'native',
  'audio/flac': 'native',
  'audio/x-flac': 'native',
  'application/pdf': 'native',
};
const previewUtis: Record<string, string> = {
  'public.jpeg': 'image/jpeg',
  'public.png': 'image/png',
  'com.compuserve.gif': 'image/gif',
  'org.webmproject.webp': 'image/webp',
  'com.microsoft.ico': 'image/x-icon',
  'public.heic': 'image/heic',
  'public.heif': 'image/heif',
  'public.tiff': 'image/tiff',
  'public.svg-image': 'image/svg+xml',
  'com.adobe.pdf': 'application/pdf',
  'public.mpeg-4': 'video/mp4',
  'com.apple.quicktime-movie': 'video/quicktime',
  'public.avi': 'video/x-msvideo',
  'public.mpeg': 'video/mpeg',
  'public.3gpp': 'video/3gpp',
  'org.matroska.mkv': 'video/x-matroska',
  'com.microsoft.windows-media-wmv': 'video/x-ms-wmv',
  'public.mp3': 'audio/mpeg',
  'public.mpeg-4-audio': 'audio/mp4',
  'public.aac-audio': 'audio/aac',
  'com.microsoft.waveform-audio': 'audio/wav',
  'org.xiph.flac': 'audio/flac',
  'org.xiph.ogg-audio': 'audio/ogg',
};
/** Filename extensions are deliberately absent; explicit unsupported MIME wins. */
export function sourcePreviewType(
  mime: string | null,
  uti: string | null,
  evidenceMime?: string,
): SourcePreviewType | null {
  const type = mime?.split(';')[0]?.trim().toLowerCase();
  const selected =
    type && type !== 'application/octet-stream'
      ? type
      : (uti && previewUtis[uti.toLowerCase()]) || evidenceMime?.split(';')[0]?.trim().toLowerCase();
  if (!selected || !Object.hasOwn(previewTypes, selected)) return null;
  return {
    kind:
      selected === 'application/pdf'
        ? 'pdf'
        : selected.startsWith('image/')
          ? 'image'
          : selected.startsWith('audio/')
            ? 'audio'
            : 'video',
    mimeType: selected,
    conversion: previewTypes[selected]!,
  };
}
/** A source's MIME/UTI is display metadata, not permission to deliver markup. */
export function sourceNativeHeaderCompatible(candidate: SourcePreviewType, evidenceMime: string | undefined): boolean {
  const evidence = sourcePreviewType(null, null, evidenceMime);
  if (candidate.kind === 'image') return evidence?.kind === 'image' && evidence.conversion === 'native';
  return ['audio', 'video'].includes(candidate.kind) && !!evidence && ['audio', 'video'].includes(evidence.kind);
}
/** Bounded recognition is evidence, never whole-file validation or decoding. */
export async function sourcePreviewHeaderMime(header: Uint8Array): Promise<string | undefined> {
  const bounded = header.subarray(0, SOURCE_PREVIEW_HEADER_BYTES);
  const legacy = sourceFileHeaderExtension(bounded);
  if (legacy) return { png: 'image/png', jpg: 'image/jpeg', ico: 'image/x-icon' }[legacy];
  try {
    const { fileTypeFromBuffer } = await import('file-type');
    const type = (await fileTypeFromBuffer(bounded))?.mime;
    // Keep the existing structured PNG/JPEG/ICO guard; magic alone must not
    // relax those legacy recognition rules for generic metadata.
    return type && ['image/png', 'image/jpeg', 'image/x-icon', 'image/vnd.microsoft.icon'].includes(type)
      ? undefined
      : type;
  } catch {
    return undefined;
  }
}
/** Display candidates only: this does not alter Ask classification or acquisition. */
export function sourceMediaType(
  mime: string | null,
  uti: string | null,
  headerExtension?: string,
): { kind: 'image' | 'video'; mimeType: string } | null {
  const headerTypes: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', ico: 'image/x-icon' };
  const candidate = sourcePreviewType(mime, uti, headerExtension ? headerTypes[headerExtension] : undefined);
  return candidate?.conversion === 'native' && (candidate.kind === 'image' || candidate.kind === 'video')
    ? { kind: candidate.kind, mimeType: candidate.mimeType }
    : null;
}
export function sourceFileHeaderExtension(header: Uint8Array): 'png' | 'jpg' | 'ico' | undefined {
  const b = Buffer.from(header.subarray(0, SOURCE_FILE_HEADER_BYTES));
  if (
    b.length >= 24 &&
    b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    b.readUInt32BE(8) === 13 &&
    b.toString('ascii', 12, 16) === 'IHDR' &&
    b.readUInt32BE(16) > 0 &&
    b.readUInt32BE(20) > 0
  )
    return 'png';
  if (
    b.length >= 6 &&
    b[0] === 255 &&
    b[1] === 216 &&
    b[2] === 255 &&
    b[3] !== undefined &&
    b[3] >= 192 &&
    b[3] <= 254 &&
    ![216, 217, 218].includes(b[3]) &&
    b.readUInt16BE(4) >= 2
  )
    return 'jpg';
  if (
    b.length >= 22 &&
    b.readUInt16LE(0) === 0 &&
    b.readUInt16LE(2) === 1 &&
    b.readUInt16LE(4) > 0 &&
    b.readUInt32LE(14) > 0 &&
    b.readUInt32LE(18) >= 6 + 16 * b.readUInt16LE(4)
  )
    return 'ico';
  return undefined;
}
export async function readSourceFileHeader(path: string): Promise<string | undefined> {
  const absolute = resolve(path),
    drive = parse(absolute).root;
  const file =
    process.platform === 'win32'
      ? (await openContainedFile({ root: drive, relativePath: absolute.slice(drive.length).split(sep).join('/') })).file
      : await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const header = Buffer.alloc(SOURCE_FILE_HEADER_BYTES);
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    return sourceFileHeaderExtension(header.subarray(0, bytesRead));
  } finally {
    await file.close();
  }
}
