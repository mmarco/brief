import type { AttentionLevel, ContactAttention } from '../attention.js';
import type { ContactRecognition, ContactStatus, NameSuggestion } from '../contactRecognition.js';
import type {
  ContactGroup,
  ContactGroupRef,
  ContactLevel,
  FavoriteOrigin,
  LevelSource,
  PriorityDefaults,
  RelationshipKind,
  SharedIdentity,
} from '../contactManagement.js';
export type { SharedIdentity } from '../contactManagement.js';
/** Contacts and their interactions. Part of the shared types (src/shared/web/types.ts re-exports every file here). */
import type { AttachmentFacts } from '../sourceRetrieval.js';
import type { SourceConversationRef } from '../chatRecipient.js';
import type { ContentBodyStatus } from './content.js';
import type { BodyFormat } from '../sourceBody/bodyDialect.js';

// ─── Increment 1: Contact view IPC payloads ───────────────────────────────

/**
 * Sources that can appear in a Content row. Subset of ContentSource: Apple
 * Calendar occurrences are Content rows since migration 008; `apple-contacts`
 * emits only Contacts and never reaches this surface.
 */
export type RowContentSource =
  | 'gmail'
  | 'outlook'
  | 'outlook-mail'
  | 'imessage'
  | 'whatsapp'
  | 'slack'
  | 'teams'
  | 'apple-notes'
  | 'obsidian'
  | 'apple-mail'
  | 'apple-calendar'
  | 'notion'
  | 'confluence'
  | 'dropbox'
  | 'onedrive'
  | 'meeting-transcript';

/** A Contact is a person unless every identity it holds is an automated sender. */
export const CONTACT_KINDS = ['person', 'service'] as const;
export type ContactKind = (typeof CONTACT_KINDS)[number];
export const CONTACT_FILTERS = ['all', 'people', 'services'] as const;
export type ContactFilter = (typeof CONTACT_FILTERS)[number];

export interface ContactSummary {
  id: string;
  displayName: string;
  avatarUri: string | null;
  /** Most recent source record involving this contact, unix ms (future occurrences excluded). */
  lastInteractionAt: number | null;
  /** That interaction was an all-day occurrence: `lastInteractionAt` is its date key, shown as a date. */
  lastInteractionAllDay?: true;
  /** Source records where one of this contact's identities is a party, each counted once. */
  contentCount: number;
  /** Guessed from its identities and correctable by the user. */
  kind?: ContactKind;
  /** False when no source has ever supplied a name: the title is its own address. */
  nameKnown?: boolean;
  /** Known status is separate from kind and display-name availability. */
  status?: ContactStatus;
  recognition?: ContactRecognition;
  /** Query text matched observed-only source wording, never an official alias. */
  matchedUnapprovedName?: string;
  /** At most five current, explicitly unapproved source name suggestions. */
  nameSuggestions?: NameSuggestion[];
  /** How many identities — addresses, numbers, handles, cards — it gathers. */
  identityCount?: number;
  /**
   * Search only: what the typed text matched when it was not the Contact's
   * name — one of its addresses, numbers or handles, or the text of a card
   * it holds (`value` is then the card's title).
   */
  matched?: ContactMatch;
  /** Who this person is to the user, as the user wrote it (add-contact-management). */
  relationship?: string | null;
  /** The user's groups this Contact is in, highest-ranked first. */
  groups?: ContactGroupRef[];
  /** Its compatible legacy encoding of the effective attention preference (contactGroups.ts). */
  level?: ContactLevel;
  attention?: ContactAttention;
  favorite?: boolean;
  /** The Favorites scope of People only: where the favorite comes from. */
  favoriteOrigins?: FavoriteOrigin[];
}

/** One group's section of People's By group order: the group, its first members A–Z, and how many it has. */
export interface PeopleGroupSection {
  group: ContactGroup;
  members: ContactSummary[];
  total: number;
}
export interface PeopleByGroup {
  sections: PeopleGroupSection[];
  nextCursor?: string | null;
  /** Contacts in no group, under the filter: Everyone else and, under Services or All, Services. */
  everyoneElse: number;
  services: number;
  defaults: PriorityDefaults;
}

/** The identity (or card) a Search Contacts result matched through. */
export interface ContactMatch {
  kind: 'email' | 'phone' | 'handle' | 'card';
  value: string;
}

export interface ContactIdentifierRow {
  kind: string;
  value: string;
  source: string | null;
}

export interface ContactDetail extends ContactSummary {
  identifiers: ContactIdentifierRow[];
  /** The organization the Contact's own Apple or Google cards name, for the header's meta line. */
  organization?: string | null;
  jobTitle?: string | null;
  metadataJson: string | null;
  /** The user's own details (add-contact-management); null until the user gives the Contact one. */
  profile: ContactProfileView | null;
  /**
   * The state Reset details… and Delete contact… preview (`contactDetailsRevision`): main refuses either
   * write with `details-changed` when the Contact's details, Groups, holders or ID changed since.
   */
  detailsRevision: string;
  /** Where its effective level comes from. */
  levelSource?: LevelSource;
  /**
   * The attention it follows once known: its effective chain without the Unknown contacts default
   * (`knownInheritanceOf`). Name review previews it; approval without a choice writes nothing (REV-02).
   */
  inheritedAttention?: { level: AttentionLevel; source: LevelSource };
}

/** One Contact as Merge with…'s confirmation shows it (complete-uat-ws04-contacts-groups D5). */
export interface ContactMergeSide {
  /** Its resolved ID: a Contact merged away is named by the one it went into. */
  id: string;
  displayName: string;
  /** How many identities — addresses, numbers, handles, cards — it gathers. */
  identityCount: number;
  /** Its source items, as its page counts them. */
  itemCount: number;
  /** Its resolved ID and identities as previewed: a confirmation refused as `merge-changed` names the side whose revision moved. */
  revision: string;
}

/**
 * The merge confirmation's preview (`previewContactMerge`): both Contacts, which one keeps its ID and
 * details, and the state the confirmation showed. Main refuses `mergeContacts(left, right, digest)` with
 * `merge-changed` when either side's ID or identities, or the survivor, changed since.
 */
export interface ContactMergePreview {
  left: ContactMergeSide;
  right: ContactMergeSide;
  survivorId: string;
  digest: string;
}

/** The user's details on a Contact, as its page shows them. */
export interface ContactProfileView {
  /** The name Brief uses, set by the user; null keeps the automatic name. */
  name: string | null;
  relationship: string | null;
  relationshipKind: RelationshipKind | null;
  /** The user made this Contact with New contact. */
  created: boolean;
  /** Left out of People; still reached from Search, Inbox, Content, links and Ask. */
  hidden: boolean;
  /** The name the Contact's own cards carry, so the page can say what the card says. */
  cardName: string | null;
}

/** Every source whose records can reach a Contact's history (all but Obsidian and Google Drive); contract.test.ts checks it against SOURCE_DESCRIPTORS. */
export const CONTACT_INTERACTION_SOURCES = [
  'gmail',
  'apple-mail',
  'outlook-mail',
  'imessage',
  'apple-notes',
  'apple-calendar',
  'google-calendar',
  'apple-contacts',
  'google-contacts',
  'whatsapp',
  'slack',
] as const;
export type ContactInteractionSource = (typeof CONTACT_INTERACTION_SOURCES)[number];
/**
 * Who sent a record, as a Contact's conversation places it (D105): the user,
 * this Contact, someone else, or nobody (events, notes, cards). `name` is the
 * Contact's name when a Contact holds the sender's identity, else the stored
 * value; `identity` is the stored value.
 */
export interface ConversationSender {
  kind: 'self' | 'contact' | 'other' | 'none';
  name: string | null;
  identity: string | null;
}
/** A party of a record; `name` is the name of the Contact holding its identity, if any. */
export interface ConversationParty {
  role: string;
  kind: string;
  value: string;
  self: boolean;
  resource: boolean;
  matchCount: number;
  matchedHere: boolean;
  name: string | null;
  /** The one Contact holding this identity; absent for a shared or unresolved identity. */
  contactId?: string | null;
  /** Present when several Contacts hold this party's identity; `name` is then its label, else its value. */
  shared?: SharedIdentity;
}
/** The chat a message belongs to; `memberCount` counts the user. */
/** A message's chat; `key` tells two chats with the same name apart (opaque, stable per chat). */
export interface ConversationThread {
  key: string;
  name: string;
  kind: 'direct' | 'group';
  memberCount: number;
}
/** A calendar occurrence's facts; `others` counts attendees that are neither the user nor the organizer. */
export interface ConversationEvent {
  start: number | null;
  end: number | null;
  allDay: boolean;
  canceled: boolean;
  removed: boolean;
  organizer: ConversationSender;
  selfAttends: boolean;
  others: number;
}
export interface ContactInteraction {
  recordId: string;
  accountId: string;
  source: ContactInteractionSource;
  timestamp: number | null;
  /** An all-day calendar occurrence: `timestamp` is its all-day date key, shown as a date. */
  allDay: boolean;
  title: string | null;
  preview: string;
  parties: ConversationParty[];
  sender: ConversationSender;
  /** The first CONVERSATION_EXCERPT_CHARS of the readable body; empty when the body is not available. */
  excerpt: string;
  excerptTruncated: boolean;
  bodyStatus: ContentBodyStatus;
  /** The stored payload's body format. The row uses it to name the dialect of `excerpt`. */
  bodyFormat: BodyFormat;
  /** A Slack row: the saved custom emoji of `excerpt` (add-slack-custom-emoji-images D4). Absent when none resolves. */
  emoji?: import('../sourceEmoji.js').SourceEmojiMap;
  conversation: ConversationThread | null;
  /** The exact scoped conversation and its user-facing label on the Contact timeline. */
  conversationKey?: string;
  conversationLabel?: string;
  chatMessage?: import('../chat.js').ChatMessage;
  slackThread?: import('../chat.js').SlackThreadSummary;
  event: ConversationEvent | null;
  /** Source-reported attachment facts; never ids or paths. */
  attachments: AttachmentFacts;
  fileDownloads?: { id: string; filename: string }[];
  /**
   * A Slack or WhatsApp row: the user's reaction requests of this record that are pending, not confirmed or failed
   * (add-emoji-reactions-and-picker). A Contact row draws no chips, so it shows these as lines. Absent when none.
   */
  reactionRequests?: import('../messageReactions.js').ReactionRequestNote[];
}
export interface ContactInteractionPage {
  items: ContactInteraction[];
  nextCursor: string | null;
}
/** One cutoff and time zone stay fixed through an upcoming-events paging chain. */
export interface ContactUpcomingOptions {
  limit: 1 | 50;
  now: number;
  timeZone: string;
  cursor?: string;
}
/** One stored attendee of a calendar event and the Contacts it resolves to. `TodayEvent` uses it too (types/today.ts). */
export interface EventAttendeeParty {
  role: string;
  value: string;
  name: string | null;
  self: boolean;
  resource: boolean;
  contacts: ContactSummary[];
}
/** A held calendar occurrence and its stored record identity. */
export interface ContactUpcomingEvent {
  recordId: string;
  source: 'apple-calendar' | 'google-calendar';
  accountId: string;
  accountLabel: string;
  accountEnabled: boolean;
  accountPhase: string;
  lastError: string | null;
  title: string;
  start: number;
  end: number;
  allDay: boolean;
  startDate: string | null;
  endDate: string | null;
  floating: boolean;
  location: string | null;
  attendees: ContactSummary[];
  attendeeParties: EventAttendeeParty[];
}
export interface ContactUpcomingPage {
  items: ContactUpcomingEvent[];
  nextCursor: string | null;
}
/** Records per source for one Contact, the same eligibility its item count uses. */
export type ContactSourceCounts = Partial<Record<ContactInteractionSource, number>>;
/** A history record's whole text, for 'Show more' past the row's excerpt. */
export interface ContactInteractionText {
  text: string;
  /** A Slack record: the saved custom emoji of `text`. */
  emoji?: import('../sourceEmoji.js').SourceEmojiMap;
  bodyStatus: ContactInteraction['bodyStatus'];
}

// ─── add-contact-ask-and-reply D148: the Contact page's reply box ─────────

/** The sources the reply box writes through, each with its existing explicit writer. */
export const CONTACT_REPLY_SOURCES = ['slack', 'whatsapp', 'imessage', 'gmail', 'apple-mail', 'outlook-mail'] as const;
export type ContactReplySource = (typeof CONTACT_REPLY_SOURCES)[number];

/** One channel Brief can write to a Contact on: one per source account (contactReplyChannels). */
export interface ContactReplyChannel {
  source: ContactReplySource;
  accountId: string;
  accountLabel: string;
  /** Slack handle value, E.164 phone, or email. */
  address: string;
  /** "@jonas", "+1 555 0100", "jonas@northwind.example". */
  label: string;
  /** The held direct conversation, for Slack, WhatsApp and iMessage; null when the first Send makes one. */
  conversation: SourceConversationRef | null;
  /** iMessage only: the service a Send uses. */
  imessageService?: 'imessage' | 'sms';
  /** The newest record either person sent on this channel. */
  lastUsedAt: number | null;
  /** When the user last chose this channel for this Contact. */
  chosenAt: number | null;
  /** The draft the box reopens: a chat draft id or a mail compose id. */
  draftRef: string | null;
  /** What the account needs before it can send, present only when it needs it. */
  step?: ContactReplyStep;
}

/** Slack ended Brief's session for the workspace; the phone removed Brief as a WhatsApp linked device. */
export type ContactReplyStep = 'slack-session-lost';

// ─── People › Favorites (refresh-people-and-suggest-groups D2) ───────────────
// Here, not in contactManagement.ts: a Contact summary there would close an import cycle through attention.ts.

export interface FavoriteContact extends ContactSummary {
  favoriteOrigins: FavoriteOrigin[];
}

/** People › Favorites: favorite Contacts, latest interaction first, 50 per page. */
export interface PeopleFavoritesPage {
  items: FavoriteContact[];
  /** Every favorite Contact, counted before the page limit. */
  total: number;
  nextCursor: string | null;
  /** Google Contacts accounts whose starred list is not completely acquired: absence there is not confirmed. */
  incompleteSources: Array<{ source: 'google-contacts'; accountId: string; accountLabel: string }>;
}
