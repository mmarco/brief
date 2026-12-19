import type { ContentContext } from './context';
import type { ContentBodyStatus } from './types/content';
import type { BodyFormat } from './sourceBody/bodyDialect';

export const MEDIA_KINDS = ['image', 'sticker', 'video', 'audio', 'document', 'other'] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];
export type AttachmentCoverage = 'complete' | 'unknown' | 'unsupported';
export type AttachmentAvailability = 'available' | 'not-downloaded' | 'unavailable' | 'unknown';
export interface AttachmentDescriptor {
  kind: MediaKind;
  filename: string | null;
  mimeType: string | null;
  declaredSize: number | null;
  availability: AttachmentAvailability;
}
export interface AttachmentFacts {
  coverage: AttachmentCoverage;
  attachments: AttachmentDescriptor[];
}
export interface AttachmentSummary {
  coverage: AttachmentCoverage;
  kinds: MediaKind[];
}

/** Stable identity of a live source record; search document and chunk IDs are caches. */
export interface SourceReference {
  kind: 'source';
  source: RetrievalMetadata['source'];
  accountId: string;
  recordId: string;
}

/** A saved copy's source: always a live source record's identity (tool-driven Ask). */
export type SavedSourceReference = SourceReference | (Omit<SourceReference, 'source'> & { source: 'teams' });

export interface RetrievalIdentifier {
  role: 'sender' | 'to' | 'cc' | 'bcc' | 'organizer' | 'creator' | 'attendee' | 'card';
  kind: 'email' | 'phone' | 'handle';
  value: string;
  name: string | null;
  self?: boolean;
  resource?: boolean;
}
export interface RetrievalTime {
  instant: number | null;
  date: string | null;
  timeZone: string | null;
}
export type RetrievalMetadata =
  | { source: 'gmail'; threadKey: string | null; labels: string[]; participants: RetrievalIdentifier[] }
  | { source: 'outlook-mail'; threadKey: string | null; folder: string; participants: RetrievalIdentifier[] }
  | { source: 'apple-mail'; threadKey: string | null; mailbox: string; participants: RetrievalIdentifier[] }
  | {
      source: 'imessage';
      chatKey: string;
      chatName: string;
      chatIdentifier: string;
      direction: 'incoming' | 'outgoing';
      participants: RetrievalIdentifier[];
    }
  | {
      source: 'whatsapp';
      chatKey: string;
      chatName: string;
      chatKind: 'direct' | 'group';
      direction: 'incoming' | 'outgoing';
      deleted: boolean;
      participants: RetrievalIdentifier[];
    }
  | { source: 'apple-notes'; folder: string | null; createdAt: number | null; modifiedAt: number | null }
  /**
   * An Obsidian note: its vault's name and vault-relative folder, never an
   * absolute path. `noteDate` is the all-day date its timestamp keys (D101).
   * Properties are names with their values as text; tags are source fields,
   * never Topics.
   */
  | {
      source: 'obsidian';
      vault: string;
      folder: string;
      noteDate: string;
      dateSource: 'property' | 'inline-field' | 'file-name' | 'modified';
      createdAt: number | null;
      modifiedAt: number | null;
      tags: string[];
      properties: Array<{ name: string; value: string }>;
    }
  | {
      source: 'apple-calendar';
      seriesKey: string | null;
      calendar: string;
      location: string | null;
      participants: RetrievalIdentifier[];
      start: RetrievalTime;
      end: RetrievalTime;
      allDay: boolean;
      floating: boolean;
      cancelled: boolean;
      removed: boolean;
    }
  | {
      source: 'google-calendar';
      seriesKey: string | null;
      calendar: string;
      location: string | null;
      participants: RetrievalIdentifier[];
      start: RetrievalTime;
      end: RetrievalTime;
      allDay: boolean;
      cancelled: boolean;
    }
  | {
      source: 'google-drive';
      mimeType: string;
      description: string | null;
      ownerNames: string[];
      ownerEmails: string[];
      parentNames: string[];
      createdAt: number | null;
      modifiedAt: number | null;
      size: number | null;
    }
  | {
      source: 'apple-contacts' | 'google-contacts';
      displayName: string;
      fields: string[];
      identifiers: RetrievalIdentifier[];
    }
  /**
   * A Slack message (add-slack-source): its conversation as a chat (a thread
   * for Ask), the reply thread it belongs to, and its parties as
   * `slack:<team>:<user>` handles. Every Slack record is `work`.
   */
  | {
      source: 'slack';
      record: 'message';
      chatKey: string;
      chatName: string;
      chatKind: 'channel' | 'private' | 'im' | 'mpim';
      replyThreadKey: string | null;
      threadRole: 'none' | 'parent' | 'reply';
      direction: 'incoming' | 'outgoing';
      system: boolean;
      mentionsSelf: boolean;
      participants: RetrievalIdentifier[];
    }
  /** A Slack profile: a card (D117). Its identifiers are the handle, the profile email and phone. */
  | {
      source: 'slack';
      record: 'profile';
      displayName: string;
      fields: string[];
      identifiers: RetrievalIdentifier[];
      bot: boolean;
      deactivated: boolean;
      external: boolean;
      self: boolean;
    }
  /**
   * A Microsoft Teams message (unify-teams-shared-surfaces): its conversation as a chat and the channel thread it
   * belongs to. Its one party is the sender: the user's own address as `self`, or another member's verified email.
   * A member without a verified email is no party. Every record is `work`.
   */
  | {
      source: 'teams';
      chatKey: string;
      chatName: string;
      chatKind: 'direct' | 'group' | 'meeting' | 'channel';
      replyThreadKey: string | null;
      threadRole: 'none' | 'reply';
      direction: 'incoming' | 'outgoing';
      mentionsSelf: boolean;
      participants: RetrievalIdentifier[];
    };
export interface RetrievalRead {
  recordId: string;
  accountId: string;
  source: RetrievalMetadata['source'];
  revision: number;
  context: ContentContext;
  timestamp: number | null;
  title: string | null;
  body: string;
  /** The stored payload's body format. Readers use it; it is not part of the text Ask sends. */
  bodyFormat: BodyFormat;
  preview: string;
  bodyStatus: ContentBodyStatus;
  metadata: RetrievalMetadata;
}

/**
 * Whether a record is an all-day calendar occurrence or an Obsidian note, whose timestamp is its
 * all-day date key (./allDayDate.ts), never an instant (fix-all-day-calendar-dates).
 */
export function isAllDayMetadata(m: RetrievalMetadata): boolean {
  // Every Obsidian note is dated by a day, never an instant (D101).
  if (m.source === 'obsidian') return true;
  return (m.source === 'apple-calendar' || m.source === 'google-calendar') && m.allDay;
}
