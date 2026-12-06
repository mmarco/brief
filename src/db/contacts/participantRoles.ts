/** The source participant roles used by every Contact-scoped retrieval path. */
export type ParticipantRole = 'sender' | 'recipient' | 'any' | 'organizer' | 'attendee';

const ROLE_VALUES: Record<Exclude<ParticipantRole, 'any'>, readonly string[]> = {
  sender: ['sender'],
  recipient: ['to', 'cc', 'bcc'],
  organizer: ['organizer', 'creator'],
  attendee: ['attendee'],
};

export function sourceParticipantRoles(role?: ParticipantRole): readonly string[] {
  return role && role !== 'any' ? ROLE_VALUES[role] : [];
}
