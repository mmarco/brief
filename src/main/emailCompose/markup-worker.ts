import { parentPort } from 'node:worker_threads';
import { emailHtmlShape, importEmailHtml, renderEmailMarkdown } from '../../shared/node/emailMarkup';
import { prepareEmailReplyQuote } from '../../shared/node/emailReplyQuote';
import { markupJobSchema, type EmailMarkupReply } from './markup-protocol';

const port = parentPort;
if (!port) throw new Error('markup-thread-required');
port.on('message', (input: unknown) => {
  const parsed = markupJobSchema.safeParse(input);
  if (!parsed.success) throw new Error('markup-invalid-job');
  const job = parsed.data;
  const reply: EmailMarkupReply =
    job.kind === 'render'
      ? { id: job.id, kind: 'render', result: renderEmailMarkdown(job.markdown) }
      : job.kind === 'prepare-reply-quote'
        ? { id: job.id, kind: 'prepare-reply-quote', result: prepareEmailReplyQuote(job.markdown) }
        : job.kind === 'shape'
          ? { id: job.id, kind: 'shape', shape: emailHtmlShape(job.html) }
          : { id: job.id, kind: 'import', result: importEmailHtml(job.html) };
  port.postMessage(reply);
});
