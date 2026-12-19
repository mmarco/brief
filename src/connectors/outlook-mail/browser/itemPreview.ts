import { importEmailHtml } from '../../../shared/node/markdown';
import { attachedItem, type AttachedItem } from './shapes';

const oneLine = (value: string) => value.replace(/[\r\n\u0000]+/g, ' ').trim();

/** A local text rendering of Outlook's structured response. Never synthesize an EML or a calendar invitation. */
export function outlookItemPreview(value: unknown): Buffer | null {
  const parsed = attachedItem.safeParse(value);
  if (!parsed.success) return null;
  const item = parsed.data;
  const event = item.__type === 'CalendarItem:#Exchange';
  if (!event && item.__type !== 'Message:#Exchange') return null;
  if (!item.Body || item.Body.IsTruncated || item.HasAttachments) return null;
  const body = (item.Body.BodyType === 'HTML' ? importEmailHtml(item.Body.Value).markdown : item.Body.Value).trim();
  if (!body || body.includes('\0')) return null;
  return Buffer.from(previewHeading(item, event) + '\n\n' + body + '\n');
}

function previewHeading(item: AttachedItem, event: boolean): string {
  const from = item.From?.Mailbox;
  const lines = [
    event ? 'Outlook calendar preview' : 'Outlook message preview',
    'Brief saved the text that Outlook provided. Open the item in Outlook for the original.',
    '',
    item.Subject && 'Subject: ' + oneLine(item.Subject),
    from &&
      (from.EmailAddress || from.Name) &&
      'From: ' + oneLine([from.Name, from.EmailAddress].filter(Boolean).join(' ')),
    item.DateTimeSent && 'Sent: ' + oneLine(item.DateTimeSent),
    event && item.Start && 'Start: ' + oneLine(item.Start),
    event && item.End && 'End: ' + oneLine(item.End),
  ];
  return lines.filter((line) => typeof line === 'string').join('\n');
}
