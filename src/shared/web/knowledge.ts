import type { InspectionSource } from './sourceInspection';

export type KnowledgeAttachmentKey = { kind: 'attachment'; recordId: string; attachmentId: string };
export type KnowledgeFileKey = KnowledgeAttachmentKey | { kind: 'added'; id: string };
export type KnowledgeKey = { kind: 'note'; recordId: string } | { kind: 'drive'; recordId: string } | KnowledgeFileKey;

export const KNOWLEDGE_FILE_ACTIONS = ['open-pdf', 'reveal', 'save', 'download', 'retry', 'cancel', 'remove'] as const;
export type KnowledgeFileAction = (typeof KNOWLEDGE_FILE_ACTIONS)[number];
export interface KnowledgeFileDetail {
  row: KnowledgeRow;
  mime: string | null;
  state: string | null;
  reason: string | null;
  progress: { completed: number; total: number | null } | null;
  actions: KnowledgeFileAction[];
  origin: {
    subject: string;
    excerpt?: string | null;
    sender: string | null;
    accountLabel: string | null;
    timestamp: number | null;
  } | null;
  pdf: boolean;
  version: string;
}

export interface KnowledgePdfPosition {
  page: number;
  scale: number | 'page-width' | 'page-fit' | 'auto' | 'page-actual';
  offset: number;
}
export interface KnowledgePdfState {
  phase: 'loading' | 'ready' | 'unavailable';
  position: KnowledgePdfPosition | null;
}
export interface KnowledgePdfEvent extends KnowledgePdfState {
  leaseId: string;
}

export interface KnowledgePdfBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const KNOWLEDGE_VIEWS = ['all', 'notes', 'attachments', 'files'] as const;
export const KNOWLEDGE_SORTS = [
  'recent',
  'oldest',
  'name',
  'sender',
  'conversation',
  'source',
  'size',
  'date',
  'availability',
] as const;
export const KNOWLEDGE_LAYOUTS = ['inbox', 'table', 'gallery', 'conversations'] as const;
export const KNOWLEDGE_SORT_DIRECTIONS = ['asc', 'desc'] as const;
export const KNOWLEDGE_FILE_TYPES = ['document', 'image', 'video', 'audio', 'archive', 'other', 'note'] as const;
export const KNOWLEDGE_AVAILABILITIES = ['local', 'online', 'unavailable'] as const;
export type KnowledgeView = (typeof KNOWLEDGE_VIEWS)[number];
export type KnowledgeSort = (typeof KNOWLEDGE_SORTS)[number];
export type KnowledgeLayout = (typeof KNOWLEDGE_LAYOUTS)[number];
export type KnowledgeSortDirection = (typeof KNOWLEDGE_SORT_DIRECTIONS)[number];
export type KnowledgeFileType = (typeof KNOWLEDGE_FILE_TYPES)[number];
export type KnowledgeAvailability = (typeof KNOWLEDGE_AVAILABILITIES)[number];
export type KnowledgeSourceKind = InspectionSource | 'added';

export interface KnowledgeListRequest {
  view: KnowledgeView;
  sort: KnowledgeSort;
  sortDirection?: KnowledgeSortDirection | undefined;
  layout?: KnowledgeLayout | undefined;
  groupKey?: string | undefined;
  selectedKey?: KnowledgeKey | undefined;
  source?: KnowledgeSourceKind | undefined;
  accountId?: string | undefined;
  starred?: boolean | undefined;
  fileType?: KnowledgeFileType | undefined;
  from?: string | undefined;
  since?: number | undefined;
  until?: number | undefined;
  availability?: KnowledgeAvailability | undefined;
  q?: string | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
}

export interface KnowledgeRow {
  messageGroup?: { key: string; count: number; heading: string; thumbnailIds: string[] };
  otherMessages?: number;
  key: KnowledgeKey;
  title: string;
  /** Display heading for a message attachment; title retains the stored filename. */
  heading?: string;
  source: KnowledgeSourceKind;
  accountId: string | null;
  accountLabel: string | null;
  timestamp: number | null;
  from: string | null;
  detail: string | null;
  fileType: KnowledgeFileType;
  matchedPage?: number;
  availability: KnowledgeAvailability;
  starred: boolean;
  sizeBytes: number | null;
}

export interface KnowledgePage {
  rows: KnowledgeRow[];
  total: number;
  nextCursor: string | null;
  generation: string;
  groups?: KnowledgeGroup[];
  selected?: KnowledgeRow | null;
}

export interface KnowledgeGroup {
  key: string;
  label: string;
  source: KnowledgeSourceKind | null;
  accountId: string | null;
  accountLabel: string | null;
  count: number;
}

export interface KnowledgeSource {
  source: KnowledgeSourceKind;
  accountId: string | null;
  label: string;
  count: number;
  status: string | null;
  checkedAt: number | null;
}

export interface KnowledgeFileImportResult {
  name: string;
  id?: string | undefined;
  error?: string | undefined;
}
