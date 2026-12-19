import type { ChatRecipient, RecipientWitness } from './chatRecipient';

/** Renderer-safe WhatsApp send facts. Native envelopes and private file paths live elsewhere. */
interface WhatsappRecipientProofBase {
  accountId: string;
  accountGeneration: number;
  storeBinding: string;
  selectedIdentity: string;
  normalizedPhone: string | null;
  verifiedJid: string;
  verifiedAliases: string[];
  draftRevision: number;
  verifiedAt: number;
}

export type WhatsappRecipientProof = WhatsappRecipientProofBase &
  (
    | {
        proofKind: 'held';
        localRecipient: ChatRecipient;
        localWitness: RecipientWitness;
      }
    | { proofKind: 'new-number' }
  );

export interface WhatsappQuoteRef {
  accountId: string;
  chatJid: string;
  recordId: string;
  messageId: string;
  senderJid: string;
  recordRevision: number;
}

export interface WhatsappMentionSpan {
  start: number;
  end: number;
  label: string;
  jid: string;
}

export interface WhatsappDraftPreparation {
  version: 1;
  recipientProofs: WhatsappRecipientProof[];
  conversationJid: string | null;
  group: { name: string; members: string[] } | null;
  quote: WhatsappQuoteRef | null;
  mentions: WhatsappMentionSpan[];
}

export type WhatsappFilePresentation = 'image' | 'video' | 'audio' | 'document';

/** Every file reference is a frozen, verified private-copy fact, never a path. */
export interface WhatsappFrozenFile {
  id: string;
  sha256: string;
  bytes: number;
  filename: string;
  mime: string;
  presentation: WhatsappFilePresentation;
}

export interface WhatsappSendSnapshot {
  draftId: string;
  revision: number;
  accountId: string;
  accountJid: string;
  accountGeneration: number;
  storeBinding: string;
  targetJid: string;
  text: string;
  mentions: WhatsappMentionSpan[];
  quote: WhatsappQuoteRef | null;
  files: WhatsappFrozenFile[];
}

/**
 * A group creation that an earlier version accepted (owner decision 2026-12-06, add-browser-session-sources D18). Brief
 * no longer creates WhatsApp groups; held batches of that kind stay readable.
 */
export interface WhatsappCreateGroupSnapshot {
  kind: 'create-group';
  draftId: string;
  revision: number;
  accountId: string;
  accountJid: string;
  accountGeneration: number;
  storeBinding: string;
  name: string;
  members: string[];
}
export interface WhatsappGroupCreationResult {
  groupJid: string;
  members: Array<{ jid: string; state: 'added' | 'failed'; code: string | null }>;
}

export type WhatsappOperationState =
  'prepared' | 'waiting' | 'uploading' | 'sending' | 'sent' | 'failed-before-dispatch' | 'uncertain' | 'cancelled';

export interface WhatsappOperation {
  id: string;
  batchId: string;
  partIndex: number;
  kind: 'text' | 'file' | 'create-group';
  requestDigest: string;
  state: WhatsappOperationState;
  nativeMessageId: string | null;
  errorCode: string | null;
  synchronizationPending: boolean;
  /** What the part sends: its text, or its file's name. The conversation shows it until the import (D4). */
  text?: string;
  filename?: string;
  groupResult?: WhatsappGroupCreationResult | null;
  /** A user-selected held group after uncertain creation, never a provider receipt. */
  userSelectedGroupJid?: string | null;
  /** Private retry relation projected as bounded IDs; each attempt keeps its own state and receipt. */
  lineage?: { rootOperationId: string; parentOperationId: string; attemptOrdinal: number };
}

export interface WhatsappBatch {
  id: string;
  draftId: string;
  revision: number;
  accountId: string;
  targetJid: string | null;
  /** When Brief authorized the batch. Every main read sets it; the conversation orders its sends by it. */
  createdAt?: number;
  operations: WhatsappOperation[];
}

export type WhatsappSendAction =
  | { action: 'preview'; draftId: string; revision: number }
  | { action: 'accept'; draftId: string; revision: number; requestId: string; previewId?: string }
  | { action: 'check'; operationId: string }
  | { action: 'retry'; operationId: string; revision: number; requestId: string }
  | { action: 'send-remaining'; batchId: string; revision: number; requestId: string }
  | { action: 'cancel'; batchId: string; revision: number; requestId: string }
  | { action: 'resolve-group'; operationId: string; groupJid: string; revision: number; requestId: string }
  | {
      action: 'repeat-uncertain';
      operationId: string;
      revision: number;
      requestId: string;
      acknowledgeDuplicateRisk: true;
    };

export type WhatsappSendResult =
  | {
      state: 'preview';
      draftId: string;
      revision: number;
      previewId: string;
      files: Array<{ id: string; presentation: WhatsappFilePresentation; documentFallback: boolean }>;
    }
  | { state: 'accepted'; batch: WhatsappBatch }
  | { state: 'sent'; operationId: string; nativeMessageId: string; synchronizationPending?: boolean }
  | { state: 'waiting' | 'uploading' | 'sending' | 'cancelled'; operationId: string }
  | { state: 'failed-before-dispatch' | 'uncertain'; operationId: string; code: string }
  | { state: 'rejected'; code: string };

/** Internal durable authorization; do not return it from a reader request. */
export interface WhatsappAuthorizedOperation {
  operationId: string;
  authorizationId: string;
  requestDigest: string;
  accountId: string;
  accountGeneration: number;
  storeBinding: string;
  kind: WhatsappOperation['kind'];
}

/** Domain-only mapping of helper status, with no native envelope or upload key. */
export type WhatsappOperationOutcome =
  | {
      state: 'sent';
      operationId: string;
      nativeMessageId: string;
      synchronizationPending: boolean;
      groupResult?: WhatsappGroupCreationResult;
    }
  | { state: 'uploading' | 'uncertain' | 'failed-before-dispatch'; operationId: string; code: string };

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\u0000-\u001f\u007f]/.test(value);
const revision = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const exact = (value: Record<string, unknown>, keys: string[]): boolean =>
  Object.keys(value).every((key) => keys.includes(key));
const wellFormed = (value: string): boolean => {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(++index);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return false;
  }
  return true;
};
const groupResult = (value: unknown): value is WhatsappGroupCreationResult =>
  object(value) &&
  text(value.groupJid) &&
  Array.isArray(value.members) &&
  value.members.length <= 32 &&
  value.members.every(
    (member: unknown) =>
      object(member) &&
      text(member.jid) &&
      (member.state === 'added' || member.state === 'failed') &&
      (member.code === null || text(member.code)) &&
      exact(member, ['jid', 'state', 'code']),
  ) &&
  exact(value, ['groupJid', 'members']);
export function validateWhatsappCreateGroupSnapshot(input: unknown): WhatsappCreateGroupSnapshot {
  if (
    !object(input) ||
    input.kind !== 'create-group' ||
    !text(input.draftId) ||
    !revision(input.revision) ||
    !text(input.accountId) ||
    !text(input.accountJid) ||
    !revision(input.accountGeneration) ||
    !text(input.storeBinding) ||
    typeof input.name !== 'string' ||
    !input.name.trim() ||
    !wellFormed(input.name) ||
    /[\u0000-\u001f\u007f]/.test(input.name) ||
    new TextEncoder().encode(input.name).length > 256 ||
    !Array.isArray(input.members) ||
    input.members.length < 1 ||
    input.members.length > 32 ||
    input.members.some(
      (member: unknown) =>
        typeof member !== 'string' || !/^[A-Za-z0-9._:-]{1,128}@(s\.whatsapp\.net|lid)$/.test(member),
    ) ||
    new Set(input.members).size !== input.members.length ||
    !exact(input, [
      'kind',
      'draftId',
      'revision',
      'accountId',
      'accountJid',
      'accountGeneration',
      'storeBinding',
      'name',
      'members',
    ])
  )
    throw new Error('invalid-whatsapp-group-snapshot');
  return input as unknown as WhatsappCreateGroupSnapshot;
}
const operation = (value: unknown): value is WhatsappOperation => {
  if (!object(value)) return false;
  return (
    text(value.id) &&
    text(value.batchId) &&
    revision(value.partIndex) &&
    ['text', 'file', 'create-group'].includes(String(value.kind)) &&
    typeof value.requestDigest === 'string' &&
    /^[a-f0-9]{64}$/.test(value.requestDigest) &&
    [
      'prepared',
      'waiting',
      'uploading',
      'sending',
      'sent',
      'failed-before-dispatch',
      'uncertain',
      'cancelled',
    ].includes(String(value.state)) &&
    (value.nativeMessageId === null || text(value.nativeMessageId)) &&
    (value.errorCode === null || text(value.errorCode)) &&
    typeof value.synchronizationPending === 'boolean' &&
    (value.text === undefined ||
      (value.kind === 'text' && typeof value.text === 'string' && value.text.length <= 64 * 1024)) &&
    (value.filename === undefined ||
      (value.kind === 'file' && typeof value.filename === 'string' && value.filename.length <= 1024)) &&
    (value.groupResult === undefined ||
      value.groupResult === null ||
      (value.kind === 'create-group' && groupResult(value.groupResult))) &&
    (value.userSelectedGroupJid === undefined ||
      value.userSelectedGroupJid === null ||
      (value.kind === 'create-group' &&
        typeof value.userSelectedGroupJid === 'string' &&
        /^\d+@g\.us$/.test(value.userSelectedGroupJid))) &&
    exact(value, [
      'id',
      'batchId',
      'partIndex',
      'kind',
      'requestDigest',
      'state',
      'nativeMessageId',
      'errorCode',
      'synchronizationPending',
      'text',
      'filename',
      'groupResult',
      'userSelectedGroupJid',
    ])
  );
};
const batch = (value: unknown): value is WhatsappBatch => {
  if (!object(value)) return false;
  return (
    text(value.id) &&
    text(value.draftId) &&
    revision(value.revision) &&
    text(value.accountId) &&
    (text(value.targetJid) ||
      (value.targetJid === null &&
        Array.isArray(value.operations) &&
        value.operations.length === 1 &&
        object(value.operations[0]) &&
        value.operations[0].kind === 'create-group')) &&
    Array.isArray(value.operations) &&
    value.operations.length <= 21 &&
    value.operations.every(operation) &&
    (value.createdAt === undefined || revision(value.createdAt)) &&
    exact(value, ['id', 'draftId', 'revision', 'accountId', 'targetJid', 'createdAt', 'operations'])
  );
};

export function validateWhatsappSendAction(input: unknown): WhatsappSendAction {
  if (!object(input)) throw new Error('invalid-whatsapp-send-action');
  const action = input.action;
  const id = (key: string): boolean => text(input[key]);
  const common = (keys: string[]): boolean =>
    revision(input.revision) && id('requestId') && exact(input, ['action', 'revision', 'requestId', ...keys]);
  const valid =
    (action === 'preview' &&
      id('draftId') &&
      revision(input.revision) &&
      exact(input, ['action', 'draftId', 'revision'])) ||
    (action === 'accept' &&
      id('draftId') &&
      (input.previewId === undefined || id('previewId')) &&
      common(['draftId', 'previewId'])) ||
    (action === 'check' && id('operationId') && exact(input, ['action', 'operationId'])) ||
    (action === 'retry' && id('operationId') && common(['operationId'])) ||
    ((action === 'send-remaining' || action === 'cancel') && id('batchId') && common(['batchId'])) ||
    (action === 'resolve-group' && id('operationId') && id('groupJid') && common(['operationId', 'groupJid'])) ||
    (action === 'repeat-uncertain' &&
      id('operationId') &&
      input.acknowledgeDuplicateRisk === true &&
      common(['operationId', 'acknowledgeDuplicateRisk']));
  if (!valid) throw new Error('invalid-whatsapp-send-action');
  return input as WhatsappSendAction;
}

export function validateWhatsappSendResult(input: unknown): WhatsappSendResult {
  if (!object(input)) throw new Error('invalid-whatsapp-send-result');
  const state = input.state;
  const valid =
    (state === 'preview' &&
      text(input.draftId) &&
      revision(input.revision) &&
      text(input.previewId) &&
      Array.isArray(input.files) &&
      input.files.length <= 20 &&
      input.files.every(
        (file: unknown) =>
          object(file) &&
          text(file.id) &&
          ['image', 'video', 'audio', 'document'].includes(String(file.presentation)) &&
          typeof file.documentFallback === 'boolean' &&
          exact(file, ['id', 'presentation', 'documentFallback']),
      ) &&
      exact(input, ['state', 'draftId', 'revision', 'previewId', 'files'])) ||
    (state === 'accepted' && batch(input.batch) && exact(input, ['state', 'batch'])) ||
    (state === 'sent' &&
      text(input.operationId) &&
      text(input.nativeMessageId) &&
      (input.synchronizationPending === undefined || typeof input.synchronizationPending === 'boolean') &&
      exact(input, ['state', 'operationId', 'nativeMessageId', 'synchronizationPending'])) ||
    (['waiting', 'uploading', 'sending', 'cancelled'].includes(String(state)) &&
      text(input.operationId) &&
      exact(input, ['state', 'operationId'])) ||
    ((state === 'failed-before-dispatch' || state === 'uncertain') &&
      text(input.operationId) &&
      text(input.code) &&
      exact(input, ['state', 'operationId', 'code'])) ||
    (state === 'rejected' && text(input.code) && exact(input, ['state', 'code']));
  if (!valid) throw new Error('invalid-whatsapp-send-result');
  return input as WhatsappSendResult;
}
