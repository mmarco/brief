import { z } from 'zod';
const uuid = z.string().uuid(),
  revision = z.number().int().min(1);
export const slackSendActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('send'), draftId: uuid, revision, requestId: uuid }).strict(),
  z.object({ action: z.literal('retry'), attemptId: uuid, requestId: uuid }).strict(),
  z.object({ action: z.literal('check'), attemptId: uuid }).strict(),
  z
    .object({
      action: z.literal('resend'),
      attemptId: uuid,
      draftId: uuid,
      revision,
      requestId: uuid,
      acknowledgeDuplicateRisk: z.literal(true),
    })
    .strict(),
  z.object({ action: z.literal('cancel'), attemptId: uuid }).strict(),
]);
export const slackSendListSchema = z
  .object({
    accountId: z.string().min(1).max(512),
    draftId: uuid.optional(),
    /** Only attempts to this one conversation: the conversation's sends (messaging-polish D4). */
    conversationId: z.string().min(1).max(512).optional(),
    cursor: z.string().max(4096).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  })
  .strict();
/** The custom emoji of one Slack account, for the emoji picker (add-emoji-reactions-and-picker D7). */
export const slackEmojiCatalogSchema = z.object({ accountId: uuid }).strict();
export const slackMentionSchema = z
  .object({
    accountId: z.string().min(1).max(512),
    query: z.string().max(200).optional(),
    limit: z.number().int().min(1).max(20).optional(),
  })
  .strict();
