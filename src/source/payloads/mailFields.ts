/** Fields and checks Gmail and Apple Mail share (refactoring-roadmap-2026-10 S3). */
import { key, list, nullableText, object, optionalDate, requireSource, text, type PayloadFields } from '../checks';
export interface SourceParticipant {
  role: 'sender' | 'to' | 'cc' | 'bcc' | 'organizer' | 'attendee';
  kind: 'email' | 'phone' | 'handle';
  value: string;
  name?: string;
}
export interface MailFields {
  messageId: string;
  threadId: string | null;
  sentAt: number | null;
  receivedAt: number | null;
  participants: SourceParticipant[];
}
/** A mail payload's participants; the first of a mail kind's own checks. */
export function validateMailParticipants(value: PayloadFields): void {
  list(value.participants);
  for (const participant of value.participants) {
    object(participant);
    const roles = ['sender', 'to', 'cc', 'bcc'];
    requireSource(typeof participant.role === 'string' && roles.includes(participant.role), 'invalid-role');
    requireSource(
      typeof participant.kind === 'string' && ['email', 'phone', 'handle'].includes(participant.kind),
      'invalid-identifier',
    );
    key(participant.value);
    if ('name' in participant) text(participant.name);
  }
}
/** A mail payload's message fields, after its participants. */
export function validateMailFields(value: PayloadFields): void {
  key(value.messageId);
  nullableText(value.threadId);
  optionalDate(value.sentAt);
  optionalDate(value.receivedAt);
}
