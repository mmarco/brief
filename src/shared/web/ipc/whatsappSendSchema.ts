import { z } from 'zod';
import { CHAT_SCHEMA } from './chatSchema';
import { validateWhatsappSendAction } from '../whatsappSend';

const id = z.string().min(1).max(512);
const uuid = z.string().uuid();
const revision = z.number().int().min(0);

export const whatsappStartDraftSchema = z.discriminatedUnion('mode', [
  z
    .object({
      mode: z.literal('phone'),
      accountId: id,
      phone: z.string().regex(/^\+[1-9][0-9]{6,14}$/),
      selectedIdentity: id,
    })
    .strict(),
  z
    .object({
      mode: z.literal('selected'),
      accountId: id,
      recipients: z.array(CHAT_SCHEMA.recipient).min(1).max(32),
      groupName: z.string().trim().min(1).max(100).nullable(),
    })
    .strict(),
]);

export const whatsappSavePendingDraftSchema = z
  .object({
    draftId: uuid,
    revision,
    body: z.string().max(1_048_576),
  })
  .strict();

export const whatsappSendActionSchema = z.custom<ReturnType<typeof validateWhatsappSendAction>>((value) => {
  try {
    validateWhatsappSendAction(value);
    return true;
  } catch {
    return false;
  }
});
