/** One filesystem leaf policy; source metadata never passes through mutation. */
export interface SourceFileNameDescriptor {
  filename?: string | null;
  mime?: string | null;
  uti?: string | null;
  media?: string | null;
  bodyFormat?: string | null;
  timestamp?: number | null;
  imessage?: boolean;
}
const MIME: Readonly<Record<string, string>> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/tiff': 'tiff',
  'image/x-icon': 'ico',
  'image/vnd.microsoft.icon': 'ico',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'text/plain': 'txt',
  'text/html': 'html',
  'text/csv': 'csv',
  'application/zip': 'zip',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
};
const UTI: Readonly<Record<string, string>> = {
  'com.adobe.pdf': 'pdf',
  'public.jpeg': 'jpg',
  'public.png': 'png',
  'com.compuserve.gif': 'gif',
  'org.webmproject.webp': 'webp',
  'public.heic': 'heic',
  'public.heif': 'heif',
  'public.tiff': 'tiff',
  'com.microsoft.ico': 'ico',
  'public.mpeg-4': 'mp4',
  'com.apple.quicktime-movie': 'mov',
  'public.mp3': 'mp3',
  'public.mpeg-4-audio': 'm4a',
  'public.aac-audio': 'aac',
  'org.xiph.ogg': 'ogg',
  'com.microsoft.waveform-audio': 'wav',
  'public.plain-text': 'txt',
  'public.html': 'html',
  'public.comma-separated-values-text': 'csv',
  'public.zip-archive': 'zip',
  'org.openxmlformats.wordprocessingml.document': 'docx',
  'org.openxmlformats.spreadsheetml.sheet': 'xlsx',
  'org.openxmlformats.presentationml.presentation': 'pptx',
};
export const SOURCE_FILE_STAGING_PREFIX = '.brief-transfer-';
export function sourceFileExtension(d: SourceFileNameDescriptor): string | undefined {
  const mime = d.mime?.split(';')[0]?.trim().toLowerCase();
  return (mime ? MIME[mime] : undefined) ?? UTI[d.uti?.toLowerCase() ?? ''];
}
export function splitSourceFileExtension(name: string): [string, string] {
  const compound = /\.(?:tar\.(?:gz|bz2|xz|zst))$/i.exec(name);
  const ordinary = /\.[^. ]{1,48}$/u.exec(name);
  const suffix = compound?.[0] ?? ordinary?.[0] ?? '';
  return suffix ? [name.slice(0, -suffix.length), suffix] : [name, ''];
}
function bounded(value: string, bytes: number): string {
  let result = '';
  for (const c of value) {
    if (Buffer.byteLength(result + c) > bytes) break;
    result += c;
  }
  return result;
}
export function sourceFileLeaf(
  d: SourceFileNameDescriptor,
  detected?: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const raw = d.filename?.split(/[\\/]/).at(-1) ?? '';
  let name = raw
    .replace(/[\x00-\x1f\x7f:]/g, '_')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '');
  const ext = sourceFileExtension(d);
  if (!name) {
    const mime = d.mime?.trim().toLowerCase() ?? '';
    const media = d.media?.toLowerCase() ?? '';
    const fallback = d.bodyFormat
      ? 'Message'
      : media === 'sticker'
        ? 'Sticker'
        : media === 'image' || media === 'photo' || mime.startsWith('image/')
          ? 'Photo'
          : media === 'video' || mime.startsWith('video/')
            ? 'Video'
            : media === 'audio' || mime.startsWith('audio/')
              ? 'Audio'
              : 'Attachment';
    name =
      fallback +
      '.' +
      (ext ?? (d.bodyFormat === 'text' ? 'txt' : d.bodyFormat) ?? (d.imessage ? detected : undefined) ?? 'bin');
  } else {
    const [stem, extension] = splitSourceFileExtension(name);
    if (d.imessage && extension.toLowerCase() === '.pluginpayloadattachment') {
      if (detected) name = stem + '.' + detected;
    } else if (!extension && (ext ?? (d.imessage ? detected : undefined))) {
      name += '.' + (ext ?? detected);
    }
  }
  return sourceFileCandidate(name, '', platform);
}
export function sourceFileCandidate(
  leaf: string,
  suffix: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === 'win32') {
    leaf = leaf.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_').replace(/[. ]+$/, '');
    // Device names are reserved even with extensions; superscript digits are device digits on Windows.
    if (/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])[ ]*(?:\.|$)/i.test(leaf)) leaf = '_' + leaf;
  }
  const [stem, originalExtension] = splitSourceFileExtension(leaf);
  const ext = bounded(originalExtension, 64);
  return (bounded(stem, 240 - Buffer.byteLength(suffix + ext)) || 'Attachment') + suffix + ext;
}
export function sourceFileCollisionKey(leaf: string): string {
  return leaf.normalize('NFD').toLowerCase();
}
export function sourceFileMinute(timestamp: number | null | undefined, now: number, timezone: string): string {
  const date = new Date(
    timestamp != null && Number.isFinite(timestamp) && Math.abs(timestamp) <= 8640000000000000 ? timestamp : now,
  );
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const part = (type: string): string => parts.find((p) => p.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}-${part('minute')}`;
}
export function sourceFileCandidates(
  leaf: string,
  minute: string,
  id: string,
  platform: NodeJS.Platform = process.platform,
): string[] {
  return [
    platform === 'win32' ? sourceFileCandidate(leaf, '', platform) : leaf,
    sourceFileCandidate(leaf, ` (${minute})`, platform),
    ...Array.from(new Set([8, 16, 32, id.length].filter((n) => n <= id.length))).map((n) =>
      sourceFileCandidate(leaf, ` (${minute} ${id.slice(0, n)})`, platform),
    ),
  ];
}
export function needsSourceFileHeader(d: SourceFileNameDescriptor): boolean {
  return (
    !!d.imessage &&
    (/\.pluginPayloadAttachment$/i.test(d.filename ?? '') ||
      (!splitSourceFileExtension(d.filename ?? '')[1] && !sourceFileExtension(d)))
  );
}
