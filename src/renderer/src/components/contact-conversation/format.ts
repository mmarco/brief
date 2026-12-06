/** Words a Contact's conversation shows about a record: source, time, sender, recipients, attachments. */
import type { AttachmentFacts } from '../../../../shared/web/sourceRetrieval.js';
import type {
  ContactInteraction,
  ConversationEvent,
  ConversationParty,
  ConversationSender,
} from '../../../../shared/web/types.js';
import { SOURCE_DESCRIPTORS } from '../../../../shared/web/sourceDescriptors.js';

export function sourceName(source: ContactInteraction['source']): string {
  return SOURCE_DESCRIPTORS[source].contentLabel;
}

export function timeOf(instant: number, locale?: string): string {
  return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(new Date(instant));
}

/** How a sender is announced: "You", the Contact's name or another sender's name. */
export function senderLabel(sender: ConversationSender, contactName: string): string {
  if (sender.kind === 'self') return 'You';
  if (sender.kind === 'contact') return contactName;
  return sender.name ?? sender.identity ?? 'Someone';
}

const partyName = (p: ConversationParty): string => p.name ?? p.value;

/**
 * A record sent from an address or number several Contacts share
 * (add-contact-management): "From a shared address · also Pedro Morgan", or
 * null. `contactName` is the Contact whose page shows it.
 */
export function sharedSenderNote(parties: readonly ConversationParty[], contactName: string): string | null {
  const sender = parties.find((p) => p.role === 'sender' && p.shared);
  if (!sender?.shared) return null;
  const what = sender.kind === 'phone' ? 'number' : sender.kind === 'email' ? 'address' : 'handle';
  const others = sender.shared.holders.map((h) => h.name).filter((name) => name !== contactName);
  const label = sender.shared.label ? ` (${sender.shared.label})` : '';
  return `From a shared ${what}${label}${others.length ? ` · also ${others.join(', ')}` : ''}`;
}

/** "To you · Cc Luis Ferreira, legal@…", or "To you, Luis Ferreira and 4 others" past three names. */
export function recipientSummary(parties: readonly ConversationParty[], contactName: string): string {
  const people = parties.filter((p) => !p.resource);
  const name = (p: ConversationParty) => (p.self ? 'you' : p.matchedHere ? contactName : partyName(p));
  const unique = (list: ConversationParty[]) => [...new Map(list.map((p) => [p.self ? 'self' : p.value, p])).values()];
  const to = unique(people.filter((p) => p.role === 'to')),
    cc = unique(people.filter((p) => p.role === 'cc' || p.role === 'bcc'));
  // A message only between the user and this Contact needs no line: its side already says who it went to.
  if ([...to, ...cc].every((p) => p.self || p.matchedHere)) return '';
  if (to.length + cc.length > 3) {
    const all = [...to, ...cc],
      shown = all.slice(0, 2).map(name);
    return `To ${shown.join(', ')} and ${all.length - shown.length} others`;
  }
  const lines = [
    to.length ? `To ${to.map(name).join(', ')}` : null,
    cc.length ? `Cc ${cc.map(name).join(', ')}` : null,
  ].filter(Boolean);
  return lines.join(' · ');
}

/** "2:00–2:45 PM" or "All day"; "Ana organized · you and 3 others". */
export function eventWhen(event: ConversationEvent, locale?: string): string {
  if (event.allDay) return 'All day';
  if (event.start === null) return 'Time not recorded';
  return event.end === null
    ? timeOf(event.start, locale)
    : `${timeOf(event.start, locale)}–${timeOf(event.end, locale)}`;
}
export function eventPeople(event: ConversationEvent, contactName: string): string {
  const organizer =
    event.organizer.kind === 'none'
      ? null
      : event.organizer.kind === 'self'
        ? 'You organized'
        : `${senderLabel(event.organizer, contactName)} organized`;
  const others = event.others === 1 ? '1 other' : `${event.others} others`;
  const attendees = event.selfAttends ? (event.others ? `you and ${others}` : 'you') : event.others ? others : null;
  return [organizer, attendees].filter(Boolean).join(' · ');
}

const NOUNS: Record<string, [string, string]> = {
  image: ['photo', 'photos'],
  sticker: ['sticker', 'stickers'],
  video: ['video', 'videos'],
  audio: ['voice note', 'voice notes'],
  document: ['file', 'files'],
  other: ['attachment', 'attachments'],
};
/** "3 photos, 1 video"; empty when there is nothing. */
export function attachmentSummary(facts: AttachmentFacts): string {
  const counts = new Map<string, number>();
  for (const a of facts.attachments) counts.set(a.kind, (counts.get(a.kind) ?? 0) + 1);
  return [...counts].map(([kind, n]) => `${n} ${NOUNS[kind]![n === 1 ? 0 : 1]}`).join(', ');
}
