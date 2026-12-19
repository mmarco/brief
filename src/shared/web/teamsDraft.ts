import { z } from 'zod';
import { CHAT_DRAFT_TEXT_BYTES } from './chat';
const key = z.string().min(1).max(2048);
export const teamsDraftTarget = z.object({ account: key, conversation: key, root: key.nullable() }).strict();
export const teamsDraftUpdate = teamsDraftTarget.extend({
  body: z
    .string()
    .max(CHAT_DRAFT_TEXT_BYTES)
    .refine((text) => new TextEncoder().encode(text).length <= CHAT_DRAFT_TEXT_BYTES),
  version: z.number().int().nonnegative().safe(),
  generation: z.number().int().nonnegative().safe(),
});
export type TeamsDraftTarget = z.infer<typeof teamsDraftTarget>;
export type TeamsDraft = z.infer<typeof teamsDraftUpdate> & { pending?: true };

/**
 * A new Teams chat's draft (unify-teams-shared-surfaces 5.11): a chat_drafts row of the Teams account with no
 * conversation yet, its chosen people and its text. `revision` fences each save and the first send.
 */
export const newTeamsChatDraft = z
  .object({
    account: key,
    id: key.nullable(),
    revision: z.number().int().nonnegative().safe(),
    body: teamsDraftUpdate.shape.body,
    recipients: z
      .array(z.object({ id: key, name: z.string().min(1).max(2048) }).strict())
      .max(50)
      .refine((people) => new Set(people.map((p) => p.id)).size === people.length),
  })
  .strict();
export type NewTeamsChatDraft = z.infer<typeof newTeamsChatDraft>;
/**
 * A saved new-chat draft as main reads it. `pending` is set while a start to its people has an attempt that is in
 * flight or uncertain: the draft is locked, and main refuses a send or a save, until the attempt settles.
 */
export type SavedNewTeamsChatDraft = NewTeamsChatDraft & { pending?: true };
/** Which new-chat draft to read: one by its id, or the newest of an account. */
export const newTeamsChatDraftQuery = z.union([z.object({ id: key }).strict(), z.object({ account: key }).strict()]);
