/**
 * One page of Teams history, as the Teams connector reads it and the Teams store saves it. It lives in the source
 * contract, so the connector and the store share it and neither imports the other.
 */
import { z } from 'zod';

const id = z.string().min(1).max(2048);
const person = z.object({ id, name: z.string(), verifiedEmail: z.string().email().optional() }).strict();
const time = z.number().int().nonnegative().safe();
const conversation = z
  .object({
    id,
    kind: z.enum(['direct', 'group', 'meeting', 'channel']),
    teamId: id.optional(),
    private: z.boolean().optional(),
    name: z.string(),
    members: z.array(person).optional(),
    membersPartial: z.boolean().optional(),
  })
  .strict()
  .refine((c) => c.kind !== 'channel' || c.teamId !== undefined);
export const teamsMessageSchema = z
  .object({
    id,
    conversation: id,
    author: id,
    body: z.string(),
    sentAt: time,
    revision: time,
    parent: id.nullable(),
    deleted: z.boolean(),
    mentions: z.array(person),
    files: z.array(z.object({ id, name: id }).strict()),
    reactions: z.array(z.object({ actor: id, emoji: id }).strict()),
    // Only a verified account-relative observation can set these flags.
    own: z.boolean().optional(),
    mentionsSelf: z.boolean().optional(),
    read: z.boolean().optional(),
  })
  .strict();
export const teamsBatchSchema = z
  .object({
    accountKey: id,
    stream: id,
    previous: z.string().nullable(),
    next: z.string().min(1),
    conversations: z.array(conversation).max(500),
    // Acquisition evidence is stripped before constructing the stored message.
    messages: z
      .array(
        teamsMessageSchema.extend({
          legacyBody: z.string().max(1000000).optional(),
          uncertainBody: z.boolean().optional(),
        }),
      )
      .max(500),
    accessLost: z.array(id).max(500).optional(),
    accessRestored: z.array(id).max(500).optional(),
  })
  .strict();
export type TeamsBatch = z.infer<typeof teamsBatchSchema>;
