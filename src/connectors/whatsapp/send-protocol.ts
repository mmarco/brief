import { exactNodeId, validFileNodeId, type FileNodeId } from '../../shared/node/fileNodeId';
import { createHash } from 'node:crypto';
import { z } from 'zod';

export const BRIEF_SEND_PROTOCOL_VERSION = 1 as const;

export interface BriefQuote {
  messageId: string;
  senderJid: string;
  chatJid: string;
}

export interface BriefFile {
  path: string;
  sha256: string;
  size: number;
  name: string;
  mime: string;
  presentation: 'image' | 'video' | 'audio' | 'document';
  expectedDevice: FileNodeId;
  expectedInode: FileNodeId;
}

/** Only an already recorded v1 file operation may use this omitted pair. */
export type LegacyBriefFileRequest = Omit<BriefSendRequest, 'kind' | 'file'> & {
  kind: 'file';
  file: Omit<BriefFile, 'expectedDevice' | 'expectedInode'> & {
    expectedDevice?: never;
    expectedInode?: never;
  };
};

export interface BriefGroup {
  name: string;
  members: string[];
}

/**
 * The user's own reaction on one held message (add-emoji-reactions-and-picker D4). `targetJid` is the
 * chat. `senderJid` is the message's bare sender JID in a group chat and null in a direct chat. An empty
 * `emoji` removes the user's reaction.
 */
export interface BriefReaction {
  messageId: string;
  senderJid: string | null;
  emoji: string;
}

export interface BriefSendRequest {
  protocolVersion: typeof BRIEF_SEND_PROTOCOL_VERSION;
  operationId: string;
  authorizationId: string;
  requestDigest?: string;
  accountJid: string;
  storeBinding: string;
  kind: 'text' | 'file' | 'create-group' | 'reaction';
  targetJid?: string;
  text?: string;
  mentions?: string[];
  quote?: BriefQuote;
  file?: BriefFile;
  group?: BriefGroup;
  reaction?: BriefReaction;
}

export interface BriefOperationLookup {
  protocolVersion: typeof BRIEF_SEND_PROTOCOL_VERSION;
  operationId: string;
  accountJid: string;
  storeBinding: string;
}
export type WhatsappOperationLookup = BriefOperationLookup;
/** A composer send's request: the draft-bound send journal never holds a reaction. */
export type WhatsappHelperExecution = BriefSendRequest & { kind: 'text' | 'file' | 'create-group' };

export interface BriefRecipientCheck {
  protocolVersion: typeof BRIEF_SEND_PROTOCOL_VERSION;
  accountJid: string;
  storeBinding: string;
  phone: string;
}
export type WhatsappRecipientCheckInput = BriefRecipientCheck;

const resultSchema = z.object({
  operationId: z.string().min(1),
  state: z.enum(['acknowledged', 'uncertain', 'uploading', 'failed-before-dispatch']),
  requestDigest: z.string().regex(/^[0-9a-f]{64}$/),
  nativeId: z.string().min(1).optional(),
  envelope: z.unknown().optional(),
  reason: z.string().optional(),
});

/**
 * The reason of a refused group creation on the browser path: Brief does not create WhatsApp groups there (owner
 * decision 2026-12-06). Nothing is dispatched.
 */
export const WHATSAPP_GROUP_CREATION_UNAVAILABLE = 'group-creation-unavailable';

/** Private helper wire result. Only a domain mapper may choose public fields. */
export type BriefOperationResult = z.infer<typeof resultSchema>;
export type WhatsappHelperOutcome = BriefOperationResult;

const recipientSchema = z.object({
  protocolVersion: z.literal(1),
  accountJid: z.string().min(1),
  storeBinding: z.string().min(1),
  phone: z.string().regex(/^[1-9][0-9]{5,14}$/),
  verified: z.boolean(),
  targetJid: z.string().min(1).optional(),
  phoneJid: z.string().min(1).optional(),
});
export type BriefRecipientResult = z.infer<typeof recipientSchema>;
export type WhatsappRecipientCheckResult = BriefRecipientResult;

const goJSONStringify = (value: unknown): string =>
  JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (character) => {
    const code = character.charCodeAt(0).toString(16).padStart(4, '0');
    return `\\u${code}`;
  });

export function isLegacyBriefFileRequest(
  request: BriefSendRequest | LegacyBriefFileRequest,
): request is LegacyBriefFileRequest {
  return (
    request.kind === 'file' &&
    request.file !== undefined &&
    !Object.prototype.hasOwnProperty.call(request.file, 'expectedDevice') &&
    !Object.prototype.hasOwnProperty.call(request.file, 'expectedInode')
  );
}

/** Go encoding/json field order, omitempty, and default HTML escaping. */
function canonicalBriefRequestWithReplay(
  request: BriefSendRequest | LegacyBriefFileRequest,
  legacyReplay: boolean,
): string {
  const file = request.file as BriefFile | undefined;
  const reaction = 'reaction' in request ? request.reaction : undefined;
  if (request.kind === 'reaction' || reaction !== undefined) validReaction(request);
  const omittedLegacyPair = legacyReplay && isLegacyBriefFileRequest(request);
  if (
    file &&
    !omittedLegacyPair &&
    (!validFileNodeId(file.expectedDevice) || !validFileNodeId(file.expectedInode, 1n))
  ) {
    throw new Error('Invalid WhatsApp file identity');
  }
  const payload = {
    protocolVersion: request.protocolVersion,
    operationId: request.operationId,
    accountJid: request.accountJid,
    storeBinding: request.storeBinding,
    kind: request.kind,
    ...(request.targetJid ? { targetJid: request.targetJid } : {}),
    ...(request.text ? { text: request.text } : {}),
    ...(request.mentions?.length ? { mentions: request.mentions } : {}),
    ...(request.quote
      ? {
          quote: {
            messageId: request.quote.messageId,
            senderJid: request.quote.senderJid,
            chatJid: request.quote.chatJid,
          },
        }
      : {}),
    ...(file
      ? {
          file: {
            path: file.path,
            sha256: file.sha256,
            size: file.size,
            name: file.name,
            mime: file.mime,
            presentation: file.presentation,
            ...(!omittedLegacyPair ? { expectedDevice: file.expectedDevice, expectedInode: file.expectedInode } : {}),
          },
        }
      : {}),
    ...(request.group ? { group: { name: request.group.name, members: request.group.members } } : {}),
    // The fork's key order: always all three keys, a null sender and an empty (removing) emoji included.
    ...(reaction
      ? { reaction: { messageId: reaction.messageId, senderJid: reaction.senderJid ?? null, emoji: reaction.emoji } }
      : {}),
  };
  return serializeBriefRequest(payload);
}

/**
 * The helper's rules for the reaction kind, checked before any digest: the chat, the message identity, the sender rule
 * of the chat and the emoji only. Text, mentions, a quote, a file or a group in a reaction, and a reaction object in
 * another kind, are refused.
 */
function validReaction(request: BriefSendRequest | LegacyBriefFileRequest): void {
  const reaction = 'reaction' in request ? request.reaction : undefined;
  const target = request.targetJid ?? '';
  const group = target.endsWith('@g.us');
  if (
    request.kind !== 'reaction' ||
    !reaction ||
    !target ||
    request.text ||
    request.mentions?.length ||
    request.quote ||
    request.file ||
    request.group ||
    !helperName(reaction.messageId) ||
    typeof reaction.emoji !== 'string' ||
    (group
      ? typeof reaction.senderJid !== 'string' ||
        !reaction.senderJid.trim() ||
        Buffer.byteLength(reaction.senderJid, 'utf8') > 256 ||
        !reaction.senderJid.includes('@')
      : reaction.senderJid !== null)
  )
    throw new Error('whatsapp-reaction-request-invalid');
}

/** Go's unicode.IsControl: C0, DEL and C1. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
/** With the `u` flag a paired surrogate is one code point, so only a lone one (invalid UTF-8) matches. */
const LONE_SURROGATE = /[\uD800-\uDFFF]/u;
/**
 * The rule for a message ID (the earlier helper's `validateReaction` with `invalidName`): not blank, at most 256 UTF-8 bytes,
 * well-formed (no lone surrogate), and no `/`, `\` or control character.
 */
function helperName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    !LONE_SURROGATE.test(value) &&
    Buffer.byteLength(value, 'utf8') <= 256 &&
    !/[/\\]/.test(value) &&
    !CONTROL.test(value)
  );
}

/** The helper request for one reaction, with its protocol digest. Nothing but the reaction fields is carried. */
export function buildBriefReactionRequest(input: {
  protocolVersion: typeof BRIEF_SEND_PROTOCOL_VERSION;
  operationId: string;
  authorizationId: string;
  accountJid: string;
  storeBinding: string;
  targetJid: string;
  reaction: BriefReaction;
}): BriefSendRequest & { requestDigest: string } {
  const request: BriefSendRequest = { ...input, kind: 'reaction', reaction: { ...input.reaction } };
  return { ...request, requestDigest: digestBriefRequest(request) };
}

export function canonicalBriefRequest(request: BriefSendRequest): string {
  return canonicalBriefRequestWithReplay(request, false);
}

export function digestBriefRequest(request: BriefSendRequest): string {
  return createHash('sha256').update(canonicalBriefRequest(request), 'utf8').digest('hex');
}

export function digestLegacyBriefFileRequest(request: LegacyBriefFileRequest): string {
  if (!isLegacyBriefFileRequest(request)) throw new Error('Invalid WhatsApp legacy file request');
  return createHash('sha256').update(canonicalBriefRequestWithReplay(request, true), 'utf8').digest('hex');
}

export function parseBriefResult(raw: unknown, request: BriefSendRequest): BriefOperationResult {
  return parseBriefResultWithDigest(raw, request.operationId, digestBriefRequest(request));
}

export function parseBriefLegacyFileResult(raw: unknown, request: LegacyBriefFileRequest): BriefOperationResult {
  return parseBriefResultWithDigest(raw, request.operationId, digestLegacyBriefFileRequest(request));
}

function parseBriefResultWithDigest(raw: unknown, operationId: string, digest: string): BriefOperationResult {
  const result = resultSchema.parse(raw);
  if (result.operationId !== operationId || result.requestDigest !== digest) {
    throw new Error('WhatsApp helper operation identity mismatch');
  }
  if (result.state === 'acknowledged' && (!result.nativeId || result.envelope === undefined)) {
    throw new Error('WhatsApp helper acknowledgement is incomplete');
  }
  return result;
}

export function parseBriefStatus(raw: unknown, lookup: BriefOperationLookup): BriefOperationResult {
  const result = resultSchema.parse(raw);
  if (result.operationId !== lookup.operationId) throw new Error('WhatsApp helper operation identity mismatch');
  return result;
}

export function parseBriefRecipient(raw: unknown, request: BriefRecipientCheck): BriefRecipientResult {
  const result = recipientSchema.parse(raw);
  if (
    result.accountJid !== request.accountJid ||
    result.storeBinding !== request.storeBinding ||
    result.phone !== request.phone ||
    (result.verified && !result.targetJid)
  ) {
    throw new Error('WhatsApp helper recipient binding mismatch');
  }
  return result;
}

/** The helper still receives Go uint64 JSON numbers; precision tokens stay private to Brief. */
export function serializeBriefRequest(request: unknown): string {
  const payload = request as { file?: Partial<BriefFile> };
  if (!payload.file) return goJSONStringify(request);
  const file = { ...payload.file };
  const raw = JSON as typeof JSON & { rawJSON(value: string): unknown };
  for (const key of ['expectedDevice', 'expectedInode'] as const) {
    if (!Object.prototype.hasOwnProperty.call(file, key)) continue;
    const value = file[key]!;
    if (!validFileNodeId(value, key === 'expectedInode' ? 1n : 0n)) throw new Error('Invalid WhatsApp file identity');
    // Assign only at the JSON transport boundary, after validation.
    (file as Record<string, unknown>)[key] =
      typeof value === 'number' ? value : raw.rawJSON(exactNodeId(value).toString());
  }
  return goJSONStringify({ ...payload, file });
}
