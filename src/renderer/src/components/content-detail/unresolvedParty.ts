/**
 * The recorded identity a message party previews when no Contact holds it (messaging-polish D1). The identifier is
 * the address, number or handle the source recorded; the suggested name is the source's own delivery name (a WhatsApp
 * push name, a Slack profile name), never a Contact's.
 */
import type { ChatMessage } from '../../../../shared/web/chat';
import type { ChatSource } from '../../../../shared/web/chatRecipient';
import type { InspectionDetail, PartyContact, WhatsappDetail } from '../../../../shared/web/sourceInspection';
import type { SharedIdentity } from '../../../../shared/web/contactManagement';
import type { SourceKind } from '../../../../shared/web/sourceDescriptors';
import type { UnresolvedIdentity } from '../ContactProfileHover';

/** A chat source's detail: a `ChatMessage` detail, or the Content detail of the same record. */
type ChatDetail = Extract<InspectionDetail, { source: ChatSource }>;
type ChatParty = ChatDetail['participants'][number];

/** A recorded party no Contact holds. Without an identifier there is nothing to preview. */
export function unresolvedIdentity(
  source: SourceKind,
  identifier: string | null | undefined,
  suggestedName?: string | null,
  conversationLabel?: string | null,
): UnresolvedIdentity | undefined {
  return identifier ? { identifier, suggestedName, source, conversationLabel } : undefined;
}

/** Slack's stored identity form, `slack:<team>:<user>`: an internal id, not something a person reads. */
const SLACK_IDENTITY = /^slack:/i;

/**
 * A Slack user no Contact holds. The card shows the profile name, never the stored `slack:<team>:<user>` identity, and
 * Find in People searches that stored identity: People search matches it through the identity's handle words. Without
 * a readable name there is no card.
 */
function unresolvedSlackUser(
  address: string | null | undefined,
  name: string | null | undefined,
  conversationLabel?: string | null,
): UnresolvedIdentity | undefined {
  const label = name?.trim();
  if (!address || !label || SLACK_IDENTITY.test(label)) return undefined;
  return { identifier: label, searchValue: address, suggestedName: null, source: 'slack', conversationLabel };
}

/** A group's or channel's own name for the card's source line. A direct conversation's title already names the person. */
export function chatGroupLabel(d: ChatDetail): string | null {
  switch (d.source) {
    case 'whatsapp':
      return d.chat.kind === 'group' ? d.chat.name : null;
    case 'imessage':
      return d.chat?.isGroup ? d.chat.name : null;
    case 'slack':
      return d.conversation.kind === 'im' ? null : d.conversation.name;
    case 'teams':
      return d.conversation.kind === 'direct' ? null : d.conversation.name;
  }
}

/**
 * The no-Contact preview of a chat party. The user has none, and neither has a party that a Contact holds. Teams
 * records a member id, not an identity a person reads, so a Teams party has none either. A Slack app or bot is not a
 * person to find, so it has none; a Slack person shows by profile name.
 */
export function unresolvedChatParty(d: ChatDetail, party: ChatParty | undefined): UnresolvedIdentity | undefined {
  if (!party || party.self || party.contact || party.shared?.holders.length || d.source === 'teams') return undefined;
  const name = 'name' in party ? party.name : null;
  if (d.source === 'slack')
    return 'bot' in party && party.bot ? undefined : unresolvedSlackUser(party.address, name, chatGroupLabel(d));
  return unresolvedIdentity(d.source, party.address, name, chatGroupLabel(d));
}

/**
 * The no-Contact preview of a WhatsApp quoted sender. A quote of the user has no recorded address, and a sender that a
 * Contact holds opens that Contact instead.
 */
export function unresolvedQuotedSender(d: WhatsappDetail): UnresolvedIdentity | undefined {
  const q = d.quoted;
  return !q || q.senderContact ? undefined : unresolvedIdentity(d.source, q.senderAddress, q.sender, chatGroupLabel(d));
}

export interface DirectPartner {
  contact: PartyContact | null;
  shared?: SharedIdentity | undefined;
  unresolved?: UnresolvedIdentity | undefined;
}

/**
 * The other participant of a direct conversation, read from a held message of it: the party that is not the user.
 * Null when the message names no such party, so the title stays plain rather than guessed from the label.
 */
export function directPartner(message: ChatMessage | undefined): DirectPartner | null {
  const d = message?.detail;
  const party = d?.participants.find((p) => !p.self);
  if (d && party) return { contact: party.contact, shared: party.shared, unresolved: unresolvedChatParty(d, party) };
  const who = message?.who;
  if (!message || who?.kind !== 'person') return null;
  const source = message.conversation.source;
  return {
    contact: who.contact,
    shared: who.shared,
    unresolved:
      source === 'teams'
        ? undefined
        : source === 'slack'
          ? unresolvedSlackUser(who.identity, who.name)
          : unresolvedIdentity(source, who.identity),
  };
}
