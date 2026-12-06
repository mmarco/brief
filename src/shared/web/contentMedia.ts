/** Live decoder access only; never used by Markdown, retrieval or frozen Ask copies. */
export const CONTENT_MEDIA_SOURCES = [
  'gmail',
  'apple-mail',
  'outlook-mail',
  'imessage',
  'whatsapp',
  'obsidian',
  'slack',
] as const;
/**
 * An Obsidian embed's state (D104): `available` in a live note of a readable,
 * connected vault, else why it cannot be displayed. Nothing is copied.
 */
export const OBSIDIAN_MEDIA_STATES = [
  'available',
  'note-removed',
  'vault-unavailable',
  'disconnected',
  'unreadable',
] as const;
export type ContentMediaSource = (typeof CONTENT_MEDIA_SOURCES)[number];
export interface ContentMediaDescriptor {
  id: string;
  filename: string;
  kind: 'image' | 'video' | 'audio' | 'pdf' | 'unsupported';
  version?: string;
  preview?: 'unprepared' | 'preparing' | 'ready' | 'unsupported' | 'failed' | 'limited';
  page?: number;
  pages?: number;
  width?: number;
  height?: number;
  message?: string;
  mimeType: string | null;
  state: string;
  /** An ephemeral local capability, present only for a verified playable copy. */
  url: string | null;
}
export interface ContentMediaManifest {
  recordId: string;
  accountId: string;
  source: ContentMediaSource;
  revision: number;
  grantId: string;
  attachments: ContentMediaDescriptor[];
}

/** All work is selected by stored IDs; the renderer cannot choose files or codecs. */
export interface ContentMediaPreparation {
  grantId: string;
  fileId: string;
  requestId: string;
  page: number;
  normalize: boolean;
}
