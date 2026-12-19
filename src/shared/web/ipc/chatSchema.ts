import { z } from 'zod';
import { CHAT_DRAFT_TEXT_BYTES, CHAT_SOURCES, validConversationRef } from '../chat';
const native = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[^\u0000-\u001f\u007f]+$/);
const source = z.enum(CHAT_SOURCES),
  scope = z
    .object({ sources: z.array(source).max(CHAT_SOURCES.length), accountIds: z.array(native).max(100) })
    .strict();
const conversation = z
  .object({ source, accountId: native, nativeConversationId: native })
  .strict()
  .refine(validConversationRef, 'invalid-chat-conversation');
const recipient = z
  .object({
    source,
    accountId: native,
    nativeId: native,
    kind: z.enum(['slack-user', 'phone', 'email', 'handle']),
    label: z.string().max(4096),
    contactId: native.nullable(),
  })
  .strict();
const page = z
  .object({ scope, cursor: z.string().min(1).max(4096).optional(), limit: z.number().int().min(1).max(50).optional() })
  .strict();
const discussion = conversation
  .extend({ parentId: native })
  .strict()
  .refine((ref) => ref.source !== 'whatsapp', 'unsupported-chat-discussion');
const target = z
  .object({
    source,
    accountId: native,
    nativeConversationId: native.nullable(),
    parentId: native.nullable(),
    recipients: z.array(recipient).max(100),
  })
  .strict();
const nonnegative = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const recipientProofBase = {
  accountId: native,
  accountGeneration: nonnegative,
  storeBinding: native,
  selectedIdentity: native,
  normalizedPhone: native.nullable(),
  verifiedJid: native,
  verifiedAliases: z.array(native).max(32),
  draftRevision: nonnegative,
  verifiedAt: nonnegative,
};
const whatsappPreparation = z
  .object({
    version: z.literal(1),
    recipientProofs: z
      .array(
        z.discriminatedUnion('proofKind', [
          z.object({ ...recipientProofBase, proofKind: z.literal('new-number') }).strict(),
          z
            .object({
              ...recipientProofBase,
              proofKind: z.literal('held'),
              localRecipient: recipient,
              localWitness: z
                .object({
                  kind: z.enum(['profile', 'catalog', 'member', 'record']),
                  id: native,
                  ordinal: nonnegative,
                  revision: nonnegative,
                })
                .strict(),
            })
            .strict(),
        ]),
      )
      .max(32),
    conversationJid: native.nullable(),
    group: z
      .object({ name: z.string().min(1).max(100), members: z.array(native).min(2).max(32) })
      .strict()
      .nullable(),
    quote: z
      .object({
        accountId: native,
        chatJid: native,
        recordId: native,
        messageId: native,
        senderJid: native,
        recordRevision: nonnegative,
      })
      .strict()
      .nullable(),
    mentions: z
      .array(
        z.object({ start: nonnegative, end: nonnegative, label: z.string().min(1).max(200), jid: native }).strict(),
      )
      .max(1024),
  })
  .strict();
export const CHAT_SCHEMA = {
  source,
  scope,
  conversation,
  recipient,
  page,
  native,
  conversations: page
    .extend({
      kinds: z
        .array(z.enum(['channel', 'private', 'direct', 'group']))
        .max(4)
        .optional(),
      order: z.enum(['recent', 'alphabetical']).optional(),
    })
    .strict(),
  // fix-chat-hidden-accounts: the choice names the hidden accounts; the derived `accountIds` is never accepted.
  navigation: z
    .object({
      mode: z.enum(['chat', 'brief']),
      sources: scope.shape.sources,
      hiddenAccountIds: scope.shape.accountIds,
    })
    .strict(),
  history: z
    .object({
      conversation,
      cursor: z.string().min(1).max(4096).optional(),
      limit: z.number().int().min(1).max(50).optional(),
      aroundId: native.optional(),
      parentId: native.optional(),
      direction: z.enum(['older', 'newer']).optional(),
    })
    .strict(),
  threads: page.extend({ limit: z.number().int().min(1).max(20).optional() }).strict(),
  threadExcerpts: z
    .object({
      scope,
      discussions: z
        .array(discussion)
        .min(1)
        .max(16)
        .refine(
          (refs) =>
            new Set(refs.map((r) => JSON.stringify([r.source, r.accountId, r.nativeConversationId, r.parentId])))
              .size === refs.length,
          'duplicate-discussion',
        ),
    })
    .strict(),
  threadReplies: z
    .object({
      scope,
      discussion,
      excerptGeneration: z.string().min(1).max(4096),
      cursor: z.string().min(1).max(4096).optional(),
      limit: z.number().int().min(1).max(50).optional(),
    })
    .strict(),
  favorite: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('conversation'), conversation }).strict(),
    z.object({ kind: z.literal('contact'), contactId: native }).strict(),
    z.object({ kind: z.literal('search'), query: z.string().max(4096), contactId: native.optional() }).strict(),
  ]),
  discussion: z.object({ source, accountId: native, nativeConversationId: native, parentId: native }).strict(),
  save: z
    .object({
      id: z.string().uuid().optional(),
      revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
      target,
      body: z.string().max(CHAT_DRAFT_TEXT_BYTES),
      slackComposition: z
        .object({
          version: z.literal(1),
          mentions: z
            .array(
              z
                .object({
                  start: z.number().int().min(0),
                  end: z.number().int().min(1),
                  userId: z.string().regex(/^[UW][A-Z0-9]{1,63}$/),
                  label: z.string().min(1).max(200),
                })
                .strict(),
            )
            .max(1024),
        })
        .strict()
        .nullable()
        .optional(),
      whatsappPreparation: whatsappPreparation.nullable().optional(),
      imessagePreparation: imessagePreparationSchema.nullable().optional(),
    })
    .strict(),
};
import { imessagePreparationSchema } from './imessageSendSchema';
