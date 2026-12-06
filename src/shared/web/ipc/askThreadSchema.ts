import { z } from 'zod';
import { INBOX_SCHEMA } from './inboxSchema';

const id = z.string().min(1).max(65_536);
const selection = z.object({ chatId: id, itemId: id, headMessageId: id, recordId: id.optional() }).strict();
const chat = INBOX_SCHEMA.chatHistory.shape;
const email = INBOX_SCHEMA.emailHistory.shape;
export const ASK_THREAD_SCHEMA = {
  selection,
  inspect: selection.safeExtend({ recordId: id }),
  chat: selection.safeExtend({
    limit: chat.limit,
    cursor: chat.cursor,
    direction: chat.direction,
    aroundId: chat.aroundId,
    parentId: chat.parentId,
    ids: chat.ids,
  }),
  email: selection.safeExtend({ limit: email.limit, cursor: email.cursor, direction: email.direction, ids: email.ids }),
};

/** The Contact page's email pane (native-email-rendering D11): the opened email names every read. */
const contactEmail = z
  .object({
    contactId: id,
    recordId: id,
    scope: z.literal('exchanges').optional(),
    generation: z.number().int().nonnegative().optional(),
  })
  .strict();
export const CONTACT_EMAIL_SCHEMA = {
  selection: contactEmail,
  email: contactEmail.safeExtend({
    limit: email.limit,
    cursor: email.cursor,
    direction: email.direction,
    ids: email.ids,
  }),
  inspect: contactEmail.safeExtend({ messageId: id }),
};
