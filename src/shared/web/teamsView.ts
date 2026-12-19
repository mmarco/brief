import { z } from 'zod';
const key = z.string().min(1).max(2048);
export const teamsQuery = z
  .object({
    account: key.optional(),
    catalog: z.enum(['recent', 'all', 'favorites', 'presence']).optional(),
    direct: z.boolean().optional(),
    conversation: key.optional(),
    root: key.optional(),
    around: key.optional(),
    query: z.string().max(150).optional(),
    after: z.string().min(1).max(32768).optional(),
    before: z.object({ id: key, sentAt: z.number().int().nonnegative().safe() }).strict().optional(),
  })
  .strict();
export type TeamsQuery = z.infer<typeof teamsQuery>;
export interface TeamsImportSettings {
  windowDays: number;
  selected: string[];
}
export interface TeamsConversation {
  private?: boolean;
  teamId?: string | null;
  account?: string;
  newest?: number | null;
  favorite?: boolean;
  id: string;
  name: string;
  kind: 'direct' | 'meeting' | 'group' | 'channel';
}
export interface TeamsMessage {
  starred?: boolean;
  revision?: number;
  id: string;
  author: string;
  body: string;
  sentAt: number;
  replies: number;
  thread?: import('./chat').SlackThreadSummary;
  reactions: string[];
  files: string[];
  fileIds?: string[];
}
export interface TeamsPermissions {
  read?: boolean;
  recipients?: boolean;
  mentions?: boolean;
  files?: boolean;
  previewFiles?: { message: string; fileId: string }[];
  reactions?: { id: string; revision: number; choices: string[]; current: string | null }[];
  send: boolean;
  owned: { id: string; revision: number; edit: boolean; delete: boolean }[];
  /** Shown messages with an edit, delete or reaction attempt in flight or uncertain. They get no grant to change. */
  pending?: string[];
}
export interface TeamsView {
  attention?: import('./attention').AttentionLevel | null;
  participants?: {
    complete: false;
    members: Array<{ nativeId: string; name: string; contactId: string | null; verified: boolean }>;
  };
  permissions?: TeamsPermissions;
  hasMessages?: boolean;
  accounts: { key: string; address: string }[];
  conversations: TeamsConversation[];
  next?: string;
  more: boolean;
  messages: TeamsMessage[];
  newer?: boolean;
  older: boolean;
}
