import { z } from 'zod';

const identity = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[^\u0000-\u001f\u007f]+$/);
const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const requestId = identity.max(128);
const service = z.enum(['imessage', 'sms']);
export const imessagePreparationSchema = z
  .object({
    version: z.literal(1),
    draftRevision: revision,
    target: z.discriminatedUnion('kind', [
      z
        .object({ kind: z.literal('conversation'), guid: identity, rowId: z.number().int().positive().nullable() })
        .strict(),
      z.object({ kind: z.literal('direct'), address: identity }).strict(),
    ]),
    service,
    directApproved: z.boolean(),
  })
  .strict();

export const imessageStartDraftSchema = z
  .object({
    accountId: identity,
    address: z
      .string()
      .min(1)
      .max(320)
      .regex(/^[^\u0000-\u001f\u007f]+$/),
    service,
  })
  .strict();
const batch = { accountId: identity, batchId: identity };
const mutation = { ...batch, revision, requestId };
export const imessageSendActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('accept'), draftId: identity, revision, requestId, expectedService: service }).strict(),
  z.object({ action: z.literal('check'), ...batch, partId: identity }).strict(),
  z.object({ action: z.literal('send-remaining'), ...mutation }).strict(),
  z.object({ action: z.literal('cancel'), ...mutation }).strict(),
  z.object({ action: z.literal('retry'), ...mutation, partId: identity }).strict(),
  // Repeating uncertain work may duplicate a message: only the user's explicit acknowledgement in the
  // confirmation dialog carries this (complete-uat-ws08-compose-sending D7); main checks it again.
  z
    .object({
      action: z.literal('repeat-uncertain'),
      ...mutation,
      partId: identity,
      duplicateRiskApproved: z.literal(true),
    })
    .strict(),
  z.object({ action: z.literal('convert-reply'), draftId: identity, revision, requestId }).strict(),
]);
export const imessageBatchQuerySchema = z
  .object({
    accountId: identity,
    draftId: identity.optional(),
    conversationGuid: identity.optional(),
    cursor: z.string().min(1).max(4096).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  })
  .strict();
export const imessageHandoffSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('batch'), ...batch }).strict(),
  z.object({ kind: z.literal('reply'), recordId: identity }).strict(),
  z.object({ kind: z.literal('new-group'), draftId: identity, revision }).strict(),
]);
