import { z } from 'zod';
import { EMAIL_BODY_MAX_CHARACTERS } from '../../shared/web/emailCompose';

const text = z.string().max(EMAIL_BODY_MAX_CHARACTERS);
export const markupJobSchema = z.discriminatedUnion('kind', [
  z
    .object({
      id: z.number().int().positive(),
      kind: z.literal('render'),
      draftId: z.string(),
      revision: z.number().int().nonnegative(),
      markdown: text,
    })
    .strict(),
  z.object({ id: z.number().int().positive(), kind: z.literal('import'), html: text }).strict(),
  z.object({ id: z.number().int().positive(), kind: z.literal('prepare-reply-quote'), markdown: text }).strict(),
  z.object({ id: z.number().int().positive(), kind: z.literal('normalize-apple-mail-html'), html: text }).strict(),
]);
export type EmailMarkupJob = z.infer<typeof markupJobSchema>;
const renderResult = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('ok'),
      html: z.string(),
      text: z.string(),
      semanticFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .strict(),
  z.object({ kind: z.literal('unsupported'), reasons: z.array(z.string()) }).strict(),
]);
export const markupReplySchema = z.discriminatedUnion('kind', [
  z
    .object({
      id: z.number().int().positive(),
      kind: z.literal('prepare-reply-quote'),
      result: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('ok'), markdown: text }).strict(),
        z.object({ kind: z.literal('unsupported'), reasons: z.array(z.string()) }).strict(),
      ]),
    })
    .strict(),
  z.object({ id: z.number().int().positive(), kind: z.literal('render'), result: renderResult }).strict(),
  z
    .object({
      id: z.number().int().positive(),
      kind: z.literal('import'),
      result: z.object({ markdown: z.string(), lossyFeatures: z.array(z.string()) }).strict(),
    })
    .strict(),
  z.object({ id: z.number().int().positive(), kind: z.literal('normalize-apple-mail-html'), html: text }).strict(),
]);
export type EmailMarkupReply = z.infer<typeof markupReplySchema>;
