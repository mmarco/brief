import type {
  WhatsappFilePresentation,
  WhatsappFrozenFile,
  WhatsappMentionSpan,
  WhatsappQuoteRef,
  WhatsappSendSnapshot,
} from './whatsappSend';

export const WHATSAPP_MAX_FILES = 20;
export const WHATSAPP_MAX_FILE_BYTES = 100 * 1024 * 1024;
export const WHATSAPP_MAX_TEXT_BYTES = 64 * 1024;
export const WHATSAPP_MAX_MENTIONS = 32;

export function editWhatsappMentions(
  previousBody: string,
  nextBody: string,
  mentions: readonly WhatsappMentionSpan[],
): WhatsappMentionSpan[] {
  let start = 0,
    oldEnd = previousBody.length,
    nextEnd = nextBody.length;
  while (start < oldEnd && start < nextEnd && previousBody[start] === nextBody[start]) start++;
  while (oldEnd > start && nextEnd > start && previousBody[oldEnd - 1] === nextBody[nextEnd - 1]) {
    oldEnd--;
    nextEnd--;
  }
  const delta = nextEnd - oldEnd;
  return mentions.flatMap((span) => {
    const selected = `@${span.label}`;
    if (previousBody.slice(span.start, span.end) !== selected) return [];
    if (previousBody.slice(start, oldEnd).includes(selected) || nextBody.slice(start, nextEnd).includes(selected))
      return [];
    if (span.end <= start) return [span];
    if (span.start >= oldEnd) return [{ ...span, start: span.start + delta, end: span.end + delta }];
    return [];
  });
}

export type WhatsappSerializedPart =
  | {
      kind: 'text';
      index: number;
      text: string;
      mentions: string[];
      quote: WhatsappQuoteRef | null;
      canonicalContent: string;
    }
  | {
      kind: 'file';
      index: number;
      file: WhatsappFrozenFile;
      fallback: boolean;
      mentions: [];
      quote: WhatsappQuoteRef | null;
      canonicalContent: string;
    };

export interface WhatsappSendPreview {
  parts: WhatsappSerializedPart[];
  documentFallbacks: string[];
  totalFileBytes: number;
}

/** Stable UTF-8 bytes for the Node owner to bind into its final helper request digest. */
export function canonicalWhatsappPartBytes(part: WhatsappSerializedPart): Uint8Array {
  return new TextEncoder().encode(part.canonicalContent);
}

const jid = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}@(s\.whatsapp\.net|lid|g\.us)$/.test(value);

/** The helper's JSON decoder replaces lone surrogates, so reject them before UTF-8 encoding. */
function wellFormedUtf16(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

const safeToken = (value: unknown, maximumBytes: number): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  wellFormedUtf16(value) &&
  new TextEncoder().encode(value).length <= maximumBytes &&
  !/[\p{Cc}]/u.test(value);
const boundary = (body: string, at: number): boolean =>
  !(at > 0 && at < body.length && /[\uD800-\uDBFF]/.test(body[at - 1]!) && /[\uDC00-\uDFFF]/.test(body[at]!));

const NATIVE_MIME: Record<Exclude<WhatsappFilePresentation, 'document'>, ReadonlySet<string>> = {
  image: new Set(['image/jpeg', 'image/png', 'image/webp']),
  video: new Set(['video/mp4']),
  audio: new Set(['audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/aac']),
};

function validateMention(text: string, mention: WhatsappMentionSpan, previousEnd: number): void {
  if (
    !Number.isSafeInteger(mention.start) ||
    !Number.isSafeInteger(mention.end) ||
    mention.start < previousEnd ||
    mention.end <= mention.start ||
    mention.end > text.length ||
    !boundary(text, mention.start) ||
    !boundary(text, mention.end) ||
    typeof mention.label !== 'string' ||
    mention.label.length === 0 ||
    mention.label.length > 200 ||
    !wellFormedUtf16(mention.label) ||
    /[\p{Cc}]/u.test(mention.label) ||
    !jid(mention.jid) ||
    text.slice(mention.start, mention.end) !== `@${mention.label}`
  )
    throw new Error('invalid-whatsapp-mention');
}

function frozenFile(file: WhatsappFrozenFile): { file: WhatsappFrozenFile; fallback: boolean } {
  if (Object.keys(file).some((key) => !['id', 'sha256', 'bytes', 'filename', 'mime', 'presentation'].includes(key)))
    throw new Error('invalid-whatsapp-file');
  if (!safeToken(file.id, 512) || !/^[a-f0-9]{64}$/.test(file.sha256)) throw new Error('invalid-whatsapp-file');
  if (!Number.isSafeInteger(file.bytes) || file.bytes < 0 || file.bytes > WHATSAPP_MAX_FILE_BYTES)
    throw new Error('whatsapp-file-too-large');
  if (
    !safeToken(file.filename, 255) ||
    /[\\/]/.test(file.filename) ||
    !safeToken(file.mime, 255) ||
    !/^[a-z0-9][a-z0-9!#$&^_.+-]{0,127}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,127}$/.test(file.mime) ||
    !['image', 'video', 'audio', 'document'].includes(file.presentation)
  )
    throw new Error('invalid-whatsapp-file');
  const fallback = file.presentation !== 'document' && !NATIVE_MIME[file.presentation].has(file.mime);
  const safeFile: WhatsappFrozenFile = {
    id: file.id,
    sha256: file.sha256,
    bytes: file.bytes,
    filename: file.filename,
    mime: file.mime,
    presentation: fallback ? 'document' : file.presentation,
  };
  return { file: safeFile, fallback };
}

/** Pure ordering and canonical content. Node maps each part to the helper DTO and hashes that final request. */
export function serializeWhatsappDraft(input: WhatsappSendSnapshot): WhatsappSerializedPart[] {
  if (
    !safeToken(input.draftId, 512) ||
    !Number.isSafeInteger(input.revision) ||
    input.revision < 0 ||
    !safeToken(input.accountId, 512) ||
    !jid(input.accountJid) ||
    !Number.isSafeInteger(input.accountGeneration) ||
    input.accountGeneration < 0 ||
    !safeToken(input.storeBinding, 256) ||
    input.storeBinding.trim().length === 0 ||
    !jid(input.targetJid) ||
    typeof input.text !== 'string' ||
    !wellFormedUtf16(input.text) ||
    new TextEncoder().encode(input.text).length > WHATSAPP_MAX_TEXT_BYTES ||
    !Array.isArray(input.mentions) ||
    !Array.isArray(input.files)
  )
    throw new Error('invalid-whatsapp-snapshot');
  if (input.files.length > WHATSAPP_MAX_FILES) throw new Error('too-many-whatsapp-files');
  if (input.text.length === 0 && input.files.length === 0) throw new Error('empty-whatsapp-draft');
  if (
    input.quote !== null &&
    (typeof input.quote !== 'object' ||
      Array.isArray(input.quote) ||
      Object.keys(input.quote).some(
        (key) => !['accountId', 'chatJid', 'recordId', 'messageId', 'senderJid', 'recordRevision'].includes(key),
      ) ||
      input.quote.accountId !== input.accountId ||
      input.quote.chatJid !== input.targetJid ||
      !safeToken(input.quote.recordId, 512) ||
      !safeToken(input.quote.messageId, 256) ||
      !Number.isSafeInteger(input.quote.recordRevision) ||
      input.quote.recordRevision < 0 ||
      !jid(input.quote.senderJid))
  )
    throw new Error('invalid-whatsapp-quote');

  let previousEnd = 0;
  for (const mention of input.mentions) {
    validateMention(input.text, mention, previousEnd);
    previousEnd = mention.end;
  }

  const parts: WhatsappSerializedPart[] = [];
  if (input.text.length > 0) {
    const mentions = [...new Set(input.mentions.map((mention) => mention.jid))];
    if (mentions.length > WHATSAPP_MAX_MENTIONS) throw new Error('too-many-whatsapp-mentions');
    const content = {
      version: 1,
      index: 0,
      kind: 'text' as const,
      targetJid: input.targetJid,
      text: input.text,
      mentions,
      quote: input.quote,
    };
    parts.push({
      kind: 'text',
      index: 0,
      text: input.text,
      mentions,
      quote: input.quote,
      canonicalContent: JSON.stringify(content),
    });
  }

  for (const candidate of input.files) {
    const { file, fallback } = frozenFile(candidate);
    const index = parts.length;
    const quote = index === 0 ? input.quote : null;
    const content = {
      version: 1,
      index,
      kind: 'file' as const,
      targetJid: input.targetJid,
      file: {
        id: file.id,
        sha256: file.sha256,
        bytes: file.bytes,
        filename: file.filename,
        mime: file.mime,
        presentation: file.presentation,
      },
      quote,
    };
    parts.push({ kind: 'file', index, file, fallback, mentions: [], quote, canonicalContent: JSON.stringify(content) });
  }
  return parts;
}

export function whatsappSendPreview(input: WhatsappSendSnapshot): WhatsappSendPreview {
  const parts = serializeWhatsappDraft(input);
  return {
    parts,
    documentFallbacks: parts
      .filter((part) => part.kind === 'file' && part.fallback)
      .map((part) => (part as Extract<WhatsappSerializedPart, { kind: 'file' }>).file.id),
    totalFileBytes: parts.reduce((total, part) => total + (part.kind === 'file' ? part.file.bytes : 0), 0),
  };
}
