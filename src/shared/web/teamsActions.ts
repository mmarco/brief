import { z } from 'zod';

const id = z.string().min(1).max(2048);
const ids = z.array(id).refine((values) => new Set(values).size === values.length);
const content = { body: z.string().max(100000), mentions: ids, files: ids };
const target = { conversation: id, message: id, revision: z.number().int().nonnegative().safe() };
const chat = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('start'), recipients: ids, ...content }).strict(),
  z.object({ kind: z.literal('send'), conversation: id, root: z.null(), ...content }).strict(),
  z.object({ kind: z.literal('edit'), ...target, body: content.body.refine((v) => v.trim().length > 0) }).strict(),
  z.object({ kind: z.literal('delete'), ...target, confirmed: z.literal(true) }).strict(),
  z.object({ kind: z.literal('reaction'), ...target, emoji: id.nullable() }).strict(),
  z.object({ kind: z.literal('read'), conversation: id, read: z.boolean() }).strict(),
]);
const channelTarget = { teamId: id, root: id.nullable() };
const channel = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('send'), conversation: id, ...channelTarget, ...content }).strict(),
  z
    .object({
      kind: z.literal('edit'),
      ...target,
      ...channelTarget,
      body: content.body.refine((v) => v.trim().length > 0),
    })
    .strict(),
  z.object({ kind: z.literal('delete'), ...target, ...channelTarget, confirmed: z.literal(true) }).strict(),
]);

export const teamsActionSchema = z.union([chat, channel]);
export type TeamsAction = z.infer<typeof teamsActionSchema>;
/** Optional exact provider evidence for an eligible new chat. Existing actions retain string outcomes. */
export type TeamsActionResult =
  | 'confirmed'
  | 'refused'
  | 'uncertain'
  | { state: 'confirmed'; attempt: string; conversationId: string; messageId: string };
