/**
 * The strict schema of a reaction action (add-emoji-reactions-and-picker D2). The renderer sends a new request ID, the
 * record ID, one emoji and the action: never an account, a conversation, a native message key or a helper method.
 */
import { z } from 'zod';

/**
 * A Slack reaction name without colons: a standard or custom name (the custom name characters of
 * SLACK_CUSTOM_NAME), with an optional skin tone suffix as Slack stores it (`+1::skin-tone-3`).
 */
export const SLACK_REACTION_NAME = /^[\p{Ll}\p{Lo}\p{Lm}\p{M}\p{N}_+'-]{1,100}(?:::skin-tone-[2-6])?$/u;

const emoji = z.union([
  z.object({ char: z.string().min(1).max(64) }).strict(),
  z.object({ slackName: z.string().regex(SLACK_REACTION_NAME) }).strict(),
]);

export const messageReactionActionSchema = z
  .object({
    requestId: z.string().uuid(),
    recordId: z.string().min(1).max(65_536),
    emoji,
    action: z.enum(['add', 'remove', 'dismiss']),
  })
  .strict();
