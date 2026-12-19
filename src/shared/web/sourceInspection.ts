import type { AttentionBucket, RecordAttention } from './types/attention';
import type { InboxSource } from './types/sourceInspection';
import type { ContentBodyStatus } from './types/content';
import type { SharedIdentity } from './contactManagement';
import type { SourceLifecycleStatus } from './sourceLifecycle';
import type { BodyFormat } from './sourceBody/bodyDialect';
import { SOURCE_DESCRIPTORS, SOURCE_DESCRIPTOR_KINDS, type SourceKind } from './sourceDescriptors';
import type { BrandId } from './sourceBrands';
import type { SourceEmojiMap } from './sourceEmoji.js';
import type { ReactionAvailability, ReactionRequestMark, ReactionRequestNote } from './messageReactions.js';
export type { InboxSource, InboxAccountCount } from './types/sourceInspection';

export type InspectionSource = {
  [K in SourceKind]: (typeof SOURCE_DESCRIPTORS)[K]['card'] extends false ? K : never;
}[SourceKind];
type CardSource = Exclude<SourceKind, InspectionSource>;

const inspection = SOURCE_DESCRIPTOR_KINDS.filter(
  (source): source is InspectionSource => !SOURCE_DESCRIPTORS[source].card,
).sort((a, b) => (SOURCE_DESCRIPTORS[a].inspectionPosition ?? 0) - (SOURCE_DESCRIPTORS[b].inspectionPosition ?? 0));
const [firstInspection, ...otherInspection] = inspection;
if (!firstInspection) throw new Error('No Content source descriptors');
export const INSPECTION_SOURCES = [firstInspection, ...otherInspection] as const;
/**
 * Inbox's "All sources" feed (inbox-all-sources): the sources people send
 * things through, every account of each, merged newest first. Calendars,
 * notes, vaults and Drive stay one source at a time.
 */
const inbox = SOURCE_DESCRIPTOR_KINDS.filter(
  (source): source is InboxSource => SOURCE_DESCRIPTORS[source].inboxPosition !== null,
).sort((a, b) => (SOURCE_DESCRIPTORS[a].inboxPosition ?? 0) - (SOURCE_DESCRIPTORS[b].inboxPosition ?? 0));
const [firstInbox, ...otherInbox] = inbox;
if (!firstInbox) throw new Error('No Inbox source descriptors');
export const INBOX_FEED_SOURCES = [firstInbox, ...otherInbox] as const satisfies readonly InspectionSource[];
/** The Inbox source value that selects the merged feed. */
export const INBOX_ALL = 'all';
/** Contacts sources: inspected as cards under Contacts, not as Content. */
const cards = SOURCE_DESCRIPTOR_KINDS.filter((source): source is CardSource => SOURCE_DESCRIPTORS[source].card).sort(
  (a, b) => SOURCE_DESCRIPTORS[a].settingsPosition - SOURCE_DESCRIPTORS[b].settingsPosition,
);
const [firstCard, ...otherCards] = cards;
if (!firstCard) throw new Error('No card source descriptors');
export const CARD_SOURCES = [firstCard, ...otherCards] as const;
export interface InspectionItem {
  attention?: RecordAttention;
  /** Retained Deleted at source (retain-deleted-source-records): shown labelled; absent for a current record. */
  sourceStatus?: SourceLifecycleStatus;
  id: string;
  source: InspectionSource;
  accountId: string | null;
  title: string | null;
  preview: string;
  timestamp: number | null;
  context: 'personal' | 'work' | 'ambiguous';
  /** A read-shape label, never a stored title: iMessage's conversation (chat name, else identifier); Google Calendar's calendar name. */
  label?: string | null;
  /** Calendar sources: when the occurrence happens, and whether the provider reported it cancelled. */
  when?: CalendarWhen;
  cancelled?: boolean;
  /** Apple Calendar and Obsidian: no longer at the source; it is kept and marked, never deleted. */
  removed?: boolean;
  /** iMessage and WhatsApp: whether the user sent or received the message. */
  direction?: 'incoming' | 'outgoing' | null;
  /** WhatsApp: the message was deleted (its text is gone). */
  deleted?: boolean;
  /** Slack: the reply thread the message belongs to, and whether it starts one or replies in one. */
  thread?: 'parent' | 'reply' | null;
  /** Gmail and Apple Mail: who sent it: "Me", a verified Contact's name, else the address, never the name the sender wrote (mailSenderLabel). */
  from?: string | null;
  /**
   * Inbox read state (recordReadState.ts): mail and chats only. The user's
   * choice in Brief, else the provider's flag (mail, Slack) or, for iMessage
   * and WhatsApp, a received message at or after the account's fixed unread
   * start (chatUnreadStarts.ts). Absent where a source has no read state.
   */
  unread?: boolean;
  /** Who the row is about, for Inbox's person-first rows (rowPerson): mail, chats and calendars; null when the record names no one. */
  who?: RowPerson | null;
}
/**
 * The person (or group) an Inbox row leads with. `name` follows the
 * anti-spoof rule (contactName): "Me", a verified Contact's name, a group's
 * own name, else the address, number or handle, never a name a sender wrote.
 */
export interface RowPerson {
  kind: 'person' | 'me' | 'group';
  name: string;
  /** The user sent it: the row names who it went to ("To Anna Lopez"). */
  to: boolean;
  /** Recipients beyond the one named. */
  more: number;
  /** The Contact behind a person, for its avatar link and intro card; null for the user, a group, or before the Contact pass reaches the record. */
  contact: (PartyContact & { avatarUri: string | null }) | null;
  /** The address, number or handle this record used for them. */
  identity: string | null;
  /** A group chat's message: who wrote it, by the same rule. */
  sender?: string | null;
  /**
   * A group chat's message: the writer's Contact, by the same rule as `contact`; absent for the user, an unknown
   * writer or a shared one. The sender card sets it, as a mail sender's (compact-inbox-density-and-controls D4).
   */
  senderContact?: PartyContact;
  /** A group chat's message: several Contacts hold the writer's identity, so the sender card offers no setting. */
  senderShared?: SharedIdentity;
  /** An address or number several Contacts hold (add-contact-management): the row names its label, the card lists the holders. */
  shared?: SharedIdentity;
}
export interface InspectionSummary {
  source: InspectionSource;
  accountId: string | null;
  label: string;
  count: number;
  enabled: boolean;
  phase: string;
  lastSuccess: number | null;
  lowerBound: number | null;
  pendingBodies: number;
  pendingAttachments: number;
  failedAttachments: number;
  /** Retained Deleted at source records, apart from `count` (current records); absent when none. */
  deletedAtSourceCount?: number;
  /** Apple Mail: messages without a date, left out of the list, and messages whose attachments are unknown. */
  excludedUnknownDateCount?: number;
  unknownAttachmentMessages?: number;
  /** Files verified locally: downloaded (Gmail) or copied (iMessage). */
  storedAttachments?: number;
  /** iMessage: originals Messages no longer has on this Mac. */
  unavailableAttachments?: number;
  /** A reimport finished while legacy copies still wait for cleanup, and why. */
  cleanupError?: string | null;
  /** Calendar sources: the window's future edge covered, the calendars, and cancelled occurrences kept. */
  upperBound?: number | null;
  calendars?: Array<{ id: string; name: string; state: 'listed' | 'unlisted' | 'unavailable' }>;
  cancelledCount?: number;
  /** Apple Calendar: occurrences a complete walk no longer returned, kept and marked. */
  removedCount?: number;
  /**
   * WhatsApp: older history per chat (reached the window, nothing older on the phone, still pending, waiting for the
   * phone). `failed`: the read of the chat's older history failed. `unread`: the chat waits until the user reads it.
   */
  history?: {
    chats: number;
    reached: number;
    exhausted: number;
    pending: number;
    unanswered: number;
    failed?: number;
    unread?: number;
  };
  /** WhatsApp: media of messages older than the automatic-download period, fetched when the message is opened. */
  onDemandAttachments?: number;
  /** Obsidian: notes excluded by Obsidian's Excluded files, invalid entries skipped, placeholders and failed reads, and the vault's access. */
  excludedCount?: number;
  invalidExclusions?: string[];
  notDownloadedCount?: number;
  failedCount?: number;
  vaultAccess?: 'connected' | 'permission-needed' | 'unavailable' | 'replaced';
  /**
   * iMessage: the current failure of the sync status, a code that a page turns into words with the failure catalog
   * (make-source-imports-resilient 15.4). Absent or null while no failure is current.
   */
  failureCode?: string | null;
  /** Gmail: the account's address (its Google account key), whatever its label: compose names the account by it. */
  address?: string;
  /** Outlook Mail: the folders Brief holds (imports), all counted, with the first names by name (at most 20). */
  heldFolders?: { count: number; names: string[] };
  /**
   * Slack: conversations selected for import, those still walking to the window, a pause by Slack's rate limit, a lost
   * session, and the conversations Slack refuses (named by label with Slack's error code, at most a few; the rest counted).
   */
  slack?: {
    selected: number;
    importing: number;
    pausedUntil: number | null;
    sessionLost: boolean;
    windowDays: number;
    refused?: { count: number; examples: Array<{ label: string; code: string }> };
  };
}
export interface InspectionPage {
  rows: InspectionItem[];
  nextCursor: string | null;
}
/** A timed occurrence has instants (with zones when reported); an all-day one has dates, the end exclusive. */
export interface CalendarWhen {
  allDay: boolean;
  start: number | null;
  end: number | null;
  startDate: string | null;
  endDate: string | null;
  startZone: string | null;
  endZone: string | null;
}

// ─── Detail: one shape per source ───────────────────────────────────────────
// A detail carries only what its source records; there is no universal detail
// with fields most sources leave empty. The renderer picks one view per source
// (src/renderer/src/components/content-detail/), exhaustively, so a new source
// (Contacts, Calendar storage) adds its own type here and its own view there.

/** What every detail has: the header, the body and the import details. */
interface DetailBase {
  id: string;
  accountId: string | null;
  accountLabel: string | null;
  title: string | null;
  preview: string;
  timestamp: number | null;
  context: 'personal' | 'work' | 'ambiguous';
  bodyMd: string | null;
  /** The stored payload's body format. A reader uses it to name the dialect of `bodyMd`. */
  bodyFormat: BodyFormat;
  bodyStatus: ContentBodyStatus;
  /** The account still acquires; retained records of a disconnected account cannot retry transfers. */
  enabled: boolean;
  /** Import details: safe stored identifiers and source fields, for verification. */
  fields: Array<{ label: string; value: string }>;
  /** Retained Deleted at source (retain-deleted-source-records): shown labelled; absent for a current record. */
  sourceStatus?: SourceLifecycleStatus;
}

/**
 * The Contact that holds a party's identity (canonical-contact-display): a
 * reader opens it, and names the party by it only when `contactName` allows.
 * `name` is null while the Contact has no known name. `verified` says one of
 * the user's current contact cards holds the identity now, or a card or the
 * user's own merge joined it, AND the Contact is called by one of its current
 * cards' names. A name resting only on what a sender wrote (the same-name rule,
 * a nameless card, a merge no card names) is not, so a sender cannot pose as a
 * known person.
 */
export interface PartyContact {
  id: string;
  name: string | null;
  verified: boolean;
}
/** The name a party may be shown by instead of its own text: a verified Contact's, else null. */
export const contactName = (contact: PartyContact | null | undefined): string | null =>
  contact?.verified ? contact.name : null;

/** Mail downloads a local copy of each part (Gmail from Google, Apple Mail from Mail's files). */
export type MailAttachmentState =
  'pending' | 'on-demand' | 'downloading' | 'downloaded' | 'cancelled' | 'missing' | 'failed' | 'not-downloaded';
export interface MailAttachment {
  id: string;
  filename: string;
  mimeType: string;
  size: number | null;
  bytes: number | null;
  state: MailAttachmentState;
  error: string | null;
}
export interface MailParticipant {
  role: 'sender' | 'to' | 'cc' | 'bcc';
  name: string;
  address: string;
  contact: PartyContact | null;
  shared?: SharedIdentity | undefined;
}
export interface GmailDetail extends DetailBase {
  source: 'gmail';
  /** The account's address (its Google account key), whatever its label: compose names the account by it (R57c). */
  accountAddress?: string;
  participants: MailParticipant[];
  labels: string[];
  attachments: MailAttachment[];
  deepLinkUri: string | null;
}
export interface AppleMailDetail extends DetailBase {
  source: 'apple-mail';
  participants: MailParticipant[];
  mailbox: string;
  read: boolean;
  flagged: boolean;
  attachments: MailAttachment[];
  deepLinkUri: string | null;
}
/**
 * Outlook Mail (add-microsoft-outlook-mail): its folder, Outlook's read and flag state and categories. A `reference`
 * attachment is a cloud link, never downloaded: it carries its `link` (https or null) and settles as `missing`.
 */
export interface OutlookMailDetail extends DetailBase {
  source: 'outlook-mail';
  participants: MailParticipant[];
  folder: string;
  read: boolean;
  flagged: boolean;
  categories: string[];
  attachments: Array<MailAttachment & { kind: 'file' | 'item' | 'reference'; link: string | null }>;
  /** Graph's `webLink`: Open in Outlook, through the external-link rule. */
  deepLinkUri: string | null;
  /**
   * Kept by a keep Disconnect (specs/content-inspection "Retained after Disconnect"). Not `!enabled`: Cancel pauses an
   * account too, keeping its sign-in. The database cannot tell them apart (the sign-in is main's), so the database
   * read says false and main's Outlook module sets it (SourceModule.contentDetail).
   */
  retained: boolean;
}

/** iMessage copies each original that is on this Mac; `unavailable` means Messages no longer has it here. */
export type MessageCopyState =
  'pending' | 'on-demand' | 'copying' | 'copied' | 'cancelled' | 'missing' | 'unavailable' | 'failed';
export interface MessageAttachment {
  id: string;
  filename: string;
  mimeType: string;
  size: number | null;
  bytes: number | null;
  state: MessageCopyState;
  error: string | null;
}
/** Sender or recipient as stored; `self` is the user, whose address is the receiving handle when reported. */
export interface MessageParty {
  role: 'sender' | 'to';
  self: boolean;
  address: string;
  contact: PartyContact | null;
  shared?: SharedIdentity | undefined;
}
export interface MessageReaction {
  emoji: string;
  type: string;
  sender: string;
  contact: PartyContact | null;
  direction: 'incoming' | 'outgoing';
  timestamp: number;
}
/** `contact`: a one-to-one chat's other person, when a Contact holds them. */
export interface MessageChat {
  name: string;
  identifier: string;
  isGroup: boolean;
  service: string;
  receivingHandle: string | null;
  contact: PartyContact | null;
}
export interface ImessageDetail extends DetailBase {
  source: 'imessage';
  direction: 'incoming' | 'outgoing';
  chat: MessageChat | null;
  participants: MessageParty[];
  reactions: MessageReaction[];
  attachments: MessageAttachment[];
  replyTo: string | null;
}

/** One party to a Google Calendar occurrence, as stored; `self` is the user. */
export interface CalendarParty {
  role: 'organizer' | 'creator' | 'attendee';
  name: string | null;
  address: string;
  self: boolean;
  resource: boolean;
  optional: boolean;
  response: string | null;
  comment: string | null;
  additionalGuests: number | null;
  contact: PartyContact | null;
}
export interface GoogleCalendarDetail extends DetailBase {
  source: 'google-calendar';
  calendar: { id: string; name: string; timeZone: string | null; primary: boolean };
  when: CalendarWhen;
  status: 'confirmed' | 'tentative' | 'cancelled';
  /** When Brief learned Google cancelled it; null unless cancelled. */
  cancelledAt: number | null;
  eventType: string;
  /** A recurring occurrence: its series, its original start, and the series rules as stored (null when Google did not return them). */
  recurrence: { seriesId: string; originalStart: string | null; rules: string[] | null } | null;
  participants: CalendarParty[];
  /** Google left attendees out: the list shown is not the full list. */
  attendeesOmitted: boolean;
  location: string | null;
  conference: { name: string | null; uri: string } | null;
  attachments: Array<{ title: string; url: string; mimeType: string | null }>;
  transparency: string | null;
  visibility: string | null;
  deepLinkUri: string | null;
}

/** Drive stores metadata only. The browser action is limited to a Google-owned HTTPS URL. */
export interface GoogleDriveDetail extends DetailBase {
  source: 'google-drive';
  fileId: string;
  mimeType: string;
  description: string | null;
  ownerNames: string[];
  ownerEmails: string[];
  parentNames: string[];
  createdAt: number | null;
  modifiedAt: number | null;
  size: number | null;
  webViewLink: string;
  providerRevision: string | null;
}

/** One party to an Apple Calendar occurrence, as EventKit reported it; `self` is the user. */
export interface AppleCalendarParty {
  role: 'organizer' | 'attendee';
  name: string | null;
  address: string;
  self: boolean;
  resource: boolean;
  /** EventKit's own named enums: participant status, role and type. */
  status: string;
  participantRole: string;
  participantType: string;
  contact: PartyContact | null;
}
export interface AppleCalendarDetail extends DetailBase {
  source: 'apple-calendar';
  calendar: { id: string; name: string; kind: string; subscribed: boolean };
  /** The calendar account (EKSource) that owns it: iCloud, Exchange, On My Mac. */
  when: CalendarWhen;
  /** A timed event EventKit reported with no zone: it follows the Mac's. */
  floating: boolean;
  status: 'none' | 'confirmed' | 'tentative' | 'canceled';
  /** When Brief learned EventKit reported it canceled; null unless canceled. */
  cancelledAt: number | null;
  /** When a complete walk no longer returned it; null while it is still on the calendar. */
  removedAt: number | null;
  availability: string;
  /** A recurring occurrence: its series, its original start, whether this one was edited alone, and the rules as stored (null when they could not be expressed). */
  recurrence: { seriesId: string; originalStart: string | null; detached: boolean; rules: string[] | null } | null;
  participants: AppleCalendarParty[];
  location: string | null;
  structuredLocation: string | null;
  deepLinkUri: string | null;
}

/** An Apple Notes note, read from its source tables. */
export interface AppleNotesDetail extends DetailBase {
  source: 'apple-notes';
  participants: string[];
  deepLinkUri: string | null;
}

/**
 * WhatsApp downloads each media item from WhatsApp; `unavailable` means WhatsApp no
 * longer serves it or it is over the helper's download limit (the error says which).
 */
export type WhatsappDownloadState =
  'pending' | 'on-demand' | 'downloading' | 'downloaded' | 'cancelled' | 'missing' | 'unavailable' | 'failed';
export interface WhatsappAttachmentItem {
  id: string;
  mediaType: string;
  filename: string;
  mimeType: string;
  size: number | null;
  bytes: number | null;
  state: WhatsappDownloadState;
  error: string | null;
}
/** Sender or recipient as stored; `self` is the user; `name` is what WhatsApp shows the user for that party. */
export interface WhatsappDetailParty {
  role: 'sender' | 'to';
  self: boolean;
  name: string | null;
  address: string;
  contact: PartyContact | null;
  shared?: SharedIdentity | undefined;
}
/**
 * One person's WhatsApp reaction to a message (the renderer groups them by emoji). `request` marks the user's own
 * reaction while a request for it is unresolved or failed (add-emoji-reactions-and-picker D2).
 */
export interface WhatsappReactionItem {
  emoji: string;
  sender: string;
  self: boolean;
  contact: PartyContact | null;
  timestamp: number;
  request?: ReactionRequestMark;
}
export interface WhatsappDetail extends DetailBase {
  source: 'whatsapp';
  direction: 'incoming' | 'outgoing';
  chat: { name: string; kind: 'direct' | 'group'; contact: PartyContact | null };
  participants: WhatsappDetailParty[];
  /** The message this one replies to, when Brief holds it (never a deleted message's text). */
  quoted: {
    messageId: string;
    sender: string | null;
    /** The quoted sender's recorded number or handle; null for the user, or when Brief holds no sender. */
    senderAddress: string | null;
    senderContact: PartyContact | null;
    preview: string | null;
  } | null;
  forwarded: boolean;
  editedAt: number | null;
  /** D89: a deleted message keeps who and when, never its text. */
  deleted: { at: number; reason: 'sender-deleted' | 'deleted-for-me' | 'deleted' } | null;
  reactions: WhatsappReactionItem[];
  attachments: WhatsappAttachmentItem[];
  /** A live record only: whether the user can react now, else why not. A frozen Ask copy has none. */
  canReact?: ReactionAvailability;
  /** Every failed reaction request of this message, for the failure line. Absent when there is none. */
  reactionRequests?: ReactionRequestNote[];
  /**
   * WhatsApp's album link (messaging-polish D2): the album message's bare id, null for a message outside an album. The
   * chat reader sets it on `ChatMessage` detail; Content and Ask detail leave it absent.
   */
  albumKey?: string | null;
  /** WhatsApp's HD link: the first copy's bare id on an HD copy, else null. Set by the chat reader only. */
  hdOfKey?: string | null;
}

/** One Obsidian property as the note wrote it: name as written, type kept (dates as text). */
export interface ObsidianDetailProperty {
  name: string;
  type: 'text' | 'number' | 'boolean' | 'date' | 'datetime' | 'list' | 'object' | 'null';
  value: unknown;
}
/** One link of a note, as Content shows it: resolved to a live note (its record), a vault file, or kept as text. */
export interface ObsidianDetailLink {
  target: string;
  subpath: string | null;
  display: string | null;
  embed: boolean;
  origin: 'property' | 'body';
  resolution: 'resolved' | 'unresolved' | 'ambiguous' | 'excluded';
  note: { recordId: string; title: string } | null;
  /** A vault file's name (an attachment), never a path outside the vault. */
  file: string | null;
}
/** An Obsidian note (add-obsidian-source): vault-relative folder, its note date and where it came from, never an absolute path. */
export interface ObsidianDetail extends DetailBase {
  source: 'obsidian';
  folder: string;
  noteDate: string;
  dateSource: 'property' | 'inline-field' | 'file-name' | 'modified';
  createdAt: number | null;
  modifiedAt: number | null;
  tags: string[];
  properties: ObsidianDetailProperty[];
  propertiesState: 'none' | 'ok' | 'invalid';
  /** D98, D102: when Brief learned the note left the vault, or was excluded in Obsidian. */
  removed: { at: number; reason: 'missing' | 'excluded' } | null;
  links: ObsidianDetailLink[];
  /**
   * The live reader's map from a body wikilink's number (the grammar numbers
   * them in document order) to the note it opens (D97, D103). Only resolved
   * links to live notes; never a path.
   */
  bodyLinks: Array<{ index: number; recordId: string; title: string }>;
  /** "Open in Obsidian" (D103): whether it can open now, else why not. Main fills `not-installed`. */
  openInObsidian: { available: boolean; reason: 'not-installed' | 'removed' | 'vault-unavailable' | null };
}

/**
 * Slack downloads each file from Slack; `on-demand` waits until its message is
 * opened (D120), `unavailable` means Slack serves no bytes for it or no longer
 * serves it (the error says which).
 */
export type SlackDownloadState =
  'pending' | 'on-demand' | 'downloading' | 'downloaded' | 'cancelled' | 'missing' | 'unavailable' | 'failed';
/** `link`: a linked document's own https address (no bytes, nothing downloads); never a Slack file address. */
export interface SlackAttachmentItem {
  id: string;
  name: string;
  mimeType: string;
  mode: string;
  size: number | null;
  bytes: number | null;
  state: SlackDownloadState;
  error: string | null;
  link: string | null;
}
/** One emoji's reactions: who reacted by name ("You" for the user), as far as Slack listed them; `count` can be larger. */
export interface SlackReactionItem {
  emoji: string;
  count: number;
  self: boolean;
  by: string[];
  /** The user's request for this emoji while it is unresolved or failed (add-emoji-reactions-and-picker D2). */
  request?: ReactionRequestMark;
}
/** Sender or recipient as stored; `self` is the user; `name` is the profile name the message was imported with. */
export interface SlackDetailParty {
  role: 'sender' | 'to';
  self: boolean;
  name: string | null;
  address: string;
  bot: boolean;
  contact: PartyContact | null;
  shared?: SharedIdentity | undefined;
}
/** One other message of the same reply thread, in order. */
export interface SlackThreadItem {
  id: string;
  sender: string;
  self: boolean;
  contact: PartyContact | null;
  preview: string;
  timestamp: number;
  current: boolean;
  parent: boolean;
}
export interface SlackDetail extends DetailBase {
  source: 'slack';
  direction: 'incoming' | 'outgoing';
  conversation: { name: string; kind: 'channel' | 'private' | 'im' | 'mpim'; contact: PartyContact | null };
  participants: SlackDetailParty[];
  editedAt: number | null;
  system: boolean;
  mentionsSelf: boolean;
  reactions: SlackReactionItem[];
  attachments: SlackAttachmentItem[];
  /**
   * The reply thread: its imported messages around the opened one (the parent,
   * then a window that always holds the opened message), whether the parent or
   * some replies are outside the import window, and how many imported replies
   * fall before or after the window shown.
   */
  thread: {
    items: SlackThreadItem[];
    parentImported: boolean;
    missingReplies: number;
    earlier: number;
    later: number;
  } | null;
  /** Opens the message in Slack through the external-link rule; Brief makes no Slack request for it. */
  deepLinkUri: string | null;
  /**
   * The saved custom emoji of this message: the codes of its body and its reaction names that resolve
   * (add-slack-custom-emoji-images D4). Absent when none does; a name that is not here shows as typed.
   */
  emoji?: SourceEmojiMap;
  /** A live record only: whether the user can react now, else why not. A frozen Ask copy has none. */
  canReact?: ReactionAvailability;
  /** Every failed reaction request of this message, for the failure line. Absent when there is none. */
  reactionRequests?: ReactionRequestNote[];
}

/**
 * A Microsoft Teams message, read from the Teams tables (unify-teams-shared-surfaces). Teams holds member ids, not
 * verified addresses, so the detail names no parties.
 */
export interface TeamsDetail extends DetailBase {
  source: 'teams';
  direction: 'incoming' | 'outgoing';
  conversation: { name: string; kind: 'direct' | 'group' | 'meeting' | 'channel' };
  /** The channel post a reply belongs to, or null. */
  parent: string | null;
  mentionsSelf: boolean;
  deepLinkUri: null;
  /** The verified author only. Its address is the Teams member id: Teams names no address for a member. */
  participants: TeamsDetailParty[];
  /** One item per acquired reaction. Teams supplies no reaction time, so each carries the message time. */
  reactions: TeamsReactionItem[];
  /** The files the message names. They open through the Teams action owner, never as a stored copy. */
  files: Array<{ id: string; name: string }>;
  /** Teams supplies no edit time. */
  editedAt: null;
  /** The provider revision of the message, which the Teams action fences compare. */
  teamsRevision: number;
}
export interface TeamsDetailParty {
  role: 'sender';
  self: boolean;
  name: string | null;
  address: string;
  contact: PartyContact | null;
  shared?: SharedIdentity | undefined;
}
export type TeamsReactionItem = Omit<WhatsappReactionItem, 'request'>;

export type InspectionDetail =
  | GmailDetail
  | AppleMailDetail
  | OutlookMailDetail
  | ImessageDetail
  | GoogleCalendarDetail
  | GoogleDriveDetail
  | AppleCalendarDetail
  | AppleNotesDetail
  | WhatsappDetail
  | ObsidianDetail
  | SlackDetail
  | TeamsDetail;
export type InboxDetailResult =
  | { state: 'available'; detail: InspectionDetail }
  | { state: 'outside'; contentAvailable: true }
  | { state: 'missing' };
export interface InspectionListRequest {
  source: InspectionSource;
  accountId?: string;
  cursor?: string;
  limit: number;
}

/** One exact Settings account group. A missing or partial key never selects global data. */
export interface AccountContentRequest {
  brand: BrandId;
  key: string;
  source?: InspectionSource | 'all';
  cursor?: string;
  issueCursor?: string;
  limit: number;
}

export interface AccountContentResult {
  state: 'available' | 'retained' | 'pending-removal' | 'missing' | 'outside-mode';
  accounts: { key: string; label: string }[];
  members: { source: SourceKind; accountId: string }[];
  sources: InspectionSource[];
  cards: { source: CardSource; accountId: string }[];
  summaries: (Pick<
    InspectionSummary,
    'source' | 'accountId' | 'label' | 'count' | 'enabled' | 'phase' | 'lastSuccess'
  > & {
    errorCode: string | null;
  })[];
  total: number;
  page: InspectionPage;
  issues: {
    rows: Array<{
      recordId: string;
      source: InspectionSource;
      bodyStatus: ContentBodyStatus;
      mediaUnavailableCount: number;
      mediaFailureCode?: string | null;
      lastAttempt: number | null;
      title: string | null;
      preview: string | null;
      timestamp: number | null;
    }>;
    total: number;
    nextCursor: string | null;
  };
}
/** `unread` lists only unread Inbox items (inbox-unread-filter, recordReadState.ts's rule), before cursor limits. */
export interface InboxSourceListRequest {
  source: InboxSource;
  accountId?: string;
  cursor?: string;
  limit: number;
  unread?: boolean;
  mode?: 'standard' | 'prioritized';
  bucket?: AttentionBucket;
}
