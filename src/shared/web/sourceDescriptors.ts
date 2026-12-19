import type { RetrievalMetadata } from './sourceRetrieval';
import type { RecordNoun, SourceReach } from './importProgress';

/** Renderer-safe source identity; the source contract cannot be imported by shared/web. */
export type SourceKind = RetrievalMetadata['source'];
export type SourceBrand = 'apple' | 'google' | 'microsoft' | 'whatsapp' | 'obsidian' | 'slack';
export type SourceSearchGroup = 'mail' | 'messages' | 'calendar' | 'notes' | 'drive';
export type SourceLane = 'local' | 'google' | 'microsoft' | 'whatsapp' | 'obsidian' | 'slack';

export interface SourceDescriptor {
  /** Accessible name beside a source logo. */
  displayName: string;
  /** Content tab and record label. */
  contentLabel: string;
  /** Search result and Ask source-row label. */
  rowLabel: string;
  /** Settings connector label. */
  connectorLabel: string;
  /** Asset filename; the renderer resolves the bundled URL. */
  logoId: string;
  brand: SourceBrand;
  brandApp: string;
  brandPosition: number;
  searchGroup: SourceSearchGroup | null;
  searchPosition: number | null;
  inspectionPosition: number | null;
  inboxPosition: number | null;
  settingsPosition: number;
  chat: boolean;
  card: boolean;
  lane: SourceLane;
  /**
   * The order a first import walks records in, when verified (show-import-progress D4): Settings draws its reach
   * ruler only for a date-ordered walk. `none` where the order is unordered, unspecified or unverified.
   */
  reach: SourceReach;
  /** The source imports inside an import window, so "back to {date}" names the oldest record held inside it. */
  window: boolean;
  /** What Settings counts while the source imports ("1,204 messages so far"). */
  recordNoun: RecordNoun;
  cadenceMs: number;
  /** macOS permission name in the Inbox status card, where applicable. Only Messages needs one. */
  permission: string | null;
}

/** Per-kind facts only. Behavior and composition remain in their owning modules. */
export const SOURCE_DESCRIPTORS = {
  gmail: {
    displayName: 'Gmail',
    contentLabel: 'Gmail',
    rowLabel: 'Gmail',
    connectorLabel: 'Gmail',
    logoId: 'gmail.webp',
    brand: 'google',
    brandApp: 'Gmail',
    brandPosition: 0,
    searchGroup: 'mail',
    searchPosition: 0,
    inspectionPosition: 0,
    inboxPosition: 0,
    settingsPosition: 7,
    chat: false,
    card: false,
    lane: 'google',
    reach: 'none',
    window: true,
    recordNoun: 'messages',
    cadenceMs: 60_000,
    permission: null,
  },
  'apple-mail': {
    displayName: 'Apple Mail',
    contentLabel: 'Apple Mail',
    rowLabel: 'Mail',
    connectorLabel: 'Apple Mail',
    logoId: 'apple-mail.svg',
    brand: 'apple',
    brandApp: 'Mail',
    brandPosition: 0,
    searchGroup: 'mail',
    searchPosition: 1,
    inspectionPosition: 1,
    inboxPosition: 1,
    settingsPosition: 6,
    chat: false,
    card: false,
    lane: 'local',
    reach: 'none',
    window: true,
    recordNoun: 'messages',
    cadenceMs: 5 * 60_000,
    permission: null,
  },
  imessage: {
    displayName: 'Messages',
    contentLabel: 'Messages',
    rowLabel: 'Messages',
    connectorLabel: 'iMessage',
    logoId: 'imessage.webp',
    brand: 'apple',
    brandApp: 'Messages',
    brandPosition: 3,
    searchGroup: 'messages',
    searchPosition: 0,
    inspectionPosition: 7,
    inboxPosition: 3,
    settingsPosition: 2,
    chat: true,
    card: false,
    lane: 'local',
    reach: 'none',
    window: true,
    recordNoun: 'messages',
    cadenceMs: 60_000,
    permission: 'Full Disk Access',
  },
  'apple-notes': {
    displayName: 'Apple Notes',
    contentLabel: 'Apple Notes',
    rowLabel: 'Notes',
    connectorLabel: 'Apple Notes',
    logoId: 'apple-notes.svg',
    brand: 'apple',
    brandApp: 'Notes',
    brandPosition: 1,
    searchGroup: 'notes',
    searchPosition: 0,
    inspectionPosition: 3,
    inboxPosition: null,
    settingsPosition: 1,
    chat: false,
    card: false,
    lane: 'local',
    reach: 'none',
    window: false,
    recordNoun: 'notes',
    cadenceMs: 60_000,
    permission: null,
  },
  'apple-calendar': {
    displayName: 'Apple Calendar',
    contentLabel: 'Calendar',
    rowLabel: 'Calendar',
    connectorLabel: 'Apple Calendar',
    logoId: 'apple-calendar.svg',
    brand: 'apple',
    brandApp: 'Calendar',
    brandPosition: 2,
    searchGroup: 'calendar',
    searchPosition: 1,
    inspectionPosition: 4,
    inboxPosition: null,
    settingsPosition: 5,
    chat: false,
    card: false,
    lane: 'local',
    reach: 'oldest-first',
    window: true,
    recordNoun: 'events',
    cadenceMs: 5 * 60_000,
    permission: null,
  },
  'apple-contacts': {
    displayName: 'Apple Contacts',
    contentLabel: 'Apple Contacts',
    rowLabel: 'Apple Contacts',
    connectorLabel: 'Apple Contacts',
    logoId: 'apple-contacts.svg',
    brand: 'apple',
    brandApp: 'Contacts',
    brandPosition: 4,
    searchGroup: null,
    searchPosition: null,
    inspectionPosition: null,
    inboxPosition: null,
    settingsPosition: 0,
    chat: false,
    card: true,
    lane: 'local',
    reach: 'none',
    window: false,
    recordNoun: 'contacts',
    cadenceMs: 15 * 60_000,
    permission: null,
  },
  'google-calendar': {
    displayName: 'Google Calendar',
    contentLabel: 'Google Calendar',
    rowLabel: 'Google Calendar',
    connectorLabel: 'Google Calendar',
    logoId: 'google-calendar.webp',
    brand: 'google',
    brandApp: 'Calendar',
    brandPosition: 1,
    searchGroup: 'calendar',
    searchPosition: 0,
    inspectionPosition: 5,
    inboxPosition: null,
    settingsPosition: 8,
    chat: false,
    card: false,
    lane: 'google',
    reach: 'none',
    window: true,
    recordNoun: 'events',
    cadenceMs: 5 * 60_000,
    permission: null,
  },
  'google-contacts': {
    displayName: 'Google Contacts',
    contentLabel: 'Google Contacts',
    rowLabel: 'Google Contacts',
    connectorLabel: 'Google Contacts',
    logoId: 'google-contacts.svg',
    brand: 'google',
    brandApp: 'Contacts',
    brandPosition: 2,
    searchGroup: null,
    searchPosition: null,
    inspectionPosition: null,
    inboxPosition: null,
    settingsPosition: 9,
    chat: false,
    card: true,
    lane: 'google',
    reach: 'none',
    window: false,
    recordNoun: 'contacts',
    cadenceMs: 15 * 60_000,
    permission: null,
  },
  'google-drive': {
    displayName: 'Google Drive',
    contentLabel: 'Google Drive',
    rowLabel: 'Google Drive',
    connectorLabel: 'Google Drive',
    logoId: 'google-drive.svg',
    brand: 'google',
    brandApp: 'Drive',
    brandPosition: 3,
    searchGroup: 'drive',
    searchPosition: 0,
    inspectionPosition: 6,
    inboxPosition: null,
    settingsPosition: 10,
    chat: false,
    card: false,
    lane: 'google',
    reach: 'none',
    window: false,
    recordNoun: 'files',
    cadenceMs: 5 * 60_000,
    permission: null,
  },
  whatsapp: {
    displayName: 'WhatsApp',
    contentLabel: 'WhatsApp',
    rowLabel: 'WhatsApp',
    connectorLabel: 'WhatsApp',
    logoId: 'whatsapp.svg',
    brand: 'whatsapp',
    brandApp: 'Messages',
    brandPosition: 0,
    searchGroup: 'messages',
    searchPosition: 1,
    inspectionPosition: 8,
    inboxPosition: 4,
    settingsPosition: 3,
    chat: true,
    card: false,
    lane: 'whatsapp',
    reach: 'none',
    window: true,
    recordNoun: 'messages',
    cadenceMs: 5 * 60_000,
    permission: null,
  },
  obsidian: {
    displayName: 'Obsidian',
    contentLabel: 'Obsidian',
    rowLabel: 'Obsidian',
    connectorLabel: 'Obsidian',
    logoId: 'obsidian.svg',
    brand: 'obsidian',
    brandApp: 'Notes',
    brandPosition: 0,
    searchGroup: 'notes',
    searchPosition: 1,
    inspectionPosition: 9,
    inboxPosition: null,
    settingsPosition: 4,
    chat: false,
    card: false,
    lane: 'obsidian',
    reach: 'none',
    window: false,
    recordNoun: 'notes',
    cadenceMs: 60_000,
    permission: null,
  },
  slack: {
    displayName: 'Slack',
    contentLabel: 'Slack',
    rowLabel: 'Slack',
    connectorLabel: 'Slack',
    logoId: 'slack.svg',
    brand: 'slack',
    brandApp: 'Messages',
    brandPosition: 0,
    searchGroup: 'messages',
    searchPosition: 2,
    inspectionPosition: 10,
    inboxPosition: 5,
    settingsPosition: 11,
    chat: true,
    card: false,
    lane: 'slack',
    reach: 'none',
    window: true,
    recordNoun: 'messages',
    cadenceMs: 30_000,
    permission: null,
  },
  'outlook-mail': {
    displayName: 'Outlook Mail',
    contentLabel: 'Outlook Mail',
    rowLabel: 'Outlook Mail',
    connectorLabel: 'Outlook Mail',
    logoId: 'outlook.svg',
    brand: 'microsoft',
    brandApp: 'Outlook Mail',
    brandPosition: 0,
    searchGroup: 'mail',
    searchPosition: 2,
    inspectionPosition: 2,
    inboxPosition: 2,
    settingsPosition: 12,
    chat: false,
    card: false,
    lane: 'microsoft',
    reach: 'none',
    window: true,
    recordNoun: 'messages',
    cadenceMs: 60_000,
    permission: null,
  },
  // unify-teams-shared-surfaces D2. Teams is a chat source of the shared Chat and Inbox owners, listed after Slack.
  teams: {
    displayName: 'Microsoft Teams',
    contentLabel: 'Microsoft Teams',
    rowLabel: 'Microsoft Teams',
    connectorLabel: 'Microsoft Teams',
    logoId: 'chat-teams.webp',
    brand: 'microsoft',
    brandApp: 'Microsoft Teams',
    brandPosition: 1,
    searchGroup: 'messages',
    searchPosition: 3,
    inspectionPosition: 11,
    inboxPosition: 6,
    settingsPosition: 13,
    chat: true,
    card: false,
    lane: 'microsoft',
    reach: 'none',
    window: true,
    recordNoun: 'messages',
    cadenceMs: 300_000,
    permission: null,
  },
} as const satisfies Record<SourceKind, SourceDescriptor>;

export const SOURCE_DESCRIPTOR_KINDS: SourceKind[] = Object.keys(SOURCE_DESCRIPTORS).filter(
  (kind): kind is SourceKind => Object.hasOwn(SOURCE_DESCRIPTORS, kind),
);

export function isDescriptorSource(source: string): source is SourceKind {
  return Object.hasOwn(SOURCE_DESCRIPTORS, source);
}

/** Object.fromEntries erases literal keys; this one helper retains the selected descriptor keys. */
export function descriptorMapFor<Kind extends SourceKind, Value>(
  kinds: readonly Kind[],
  view: (kind: Kind) => Value,
): Record<Kind, Value> {
  return Object.fromEntries(kinds.map((kind) => [kind, view(kind)])) as Record<Kind, Value>;
}

export function descriptorMap<Value>(view: (kind: SourceKind) => Value): Record<SourceKind, Value> {
  return descriptorMapFor(SOURCE_DESCRIPTOR_KINDS, view);
}

export type ContentSourceKind = {
  [K in SourceKind]: (typeof SOURCE_DESCRIPTORS)[K]['card'] extends false ? K : never;
}[SourceKind];
export const DESCRIPTOR_CONTENT_KINDS = SOURCE_DESCRIPTOR_KINDS.filter(
  (kind): kind is ContentSourceKind => !SOURCE_DESCRIPTORS[kind].card,
);
export const DESCRIPTOR_CONTENT_LABELS = descriptorMapFor(
  DESCRIPTOR_CONTENT_KINDS,
  (kind) => SOURCE_DESCRIPTORS[kind].contentLabel,
);
export const DESCRIPTOR_ROW_LABELS = descriptorMapFor(
  DESCRIPTOR_CONTENT_KINDS,
  (kind) => SOURCE_DESCRIPTORS[kind].rowLabel,
);
export const DESCRIPTOR_CONNECTOR_LABELS = descriptorMap((kind) => SOURCE_DESCRIPTORS[kind].connectorLabel);
/** Each kind's own name, as beside its logo (Contact name review labels its sources with it). */
export const DESCRIPTOR_DISPLAY_NAMES = descriptorMap((kind) => SOURCE_DESCRIPTORS[kind].displayName);
export const DESCRIPTOR_PERMISSIONS: Partial<Record<SourceKind, string>> = Object.fromEntries(
  SOURCE_DESCRIPTOR_KINDS.flatMap((kind) => {
    const permission = SOURCE_DESCRIPTORS[kind].permission;
    return permission === null ? [] : [[kind, permission]];
  }),
);
