import type { KnowledgeFileKey } from './knowledge';
export const FILE_SOURCES = ['gmail', 'outlook-mail', 'apple-mail', 'slack', 'whatsapp', 'imessage', 'added'] as const;
export type FileSourceKind = (typeof FILE_SOURCES)[number];
export interface FileMatch {
  id: string;
  revision: string;
  page: number;
  pageCount: number;
  title: string;
  source: string;
  recordId: string | null;
  accountId: string | null;
  snippet: string;
  matchedBy: 'text' | 'visual' | 'both';
  pages: number[];
}
export interface FileEvidence extends FileMatch {
  nativeText: string;
  ocr: string;
  description: string;
  model: string;
  status: string;
  indexedAt?: number;
  visual?: boolean;
  embedded?: number;
  chunks?: number;
  key?: KnowledgeFileKey;
}
export interface FilePolicy {
  /** An explicit account choice takes precedence over a legacy source exclusion. */
  accounts?: { source: FileSourceKind; accountId: string; enabled: boolean }[];
  models?: Record<string, string>;
  attemptedText?: boolean;
  attemptedVision?: boolean;
  excluded: FileSourceKind[];
  paused: boolean;
  vendor: string | null;
  model: string;
  allowance: number | null;
}
export const DEFAULT_FILE_ALLOWANCE = 1000;
export function includesFileAccount(policy: FilePolicy, source: FileSourceKind, accountId: string) {
  return (
    policy.accounts?.find((row) => row.source === source && row.accountId === accountId)?.enabled ??
    !policy.excluded.includes(source)
  );
}
export interface FileSourceCoverage {
  local: number;
  oldestLocal: number | null;
  source: FileSourceKind;
  files: number;
  complete: number;
  provider: number;
  oldest: number | null;
  oldestProvider: number | null;
  newestGap: number | null;
}
export interface FileIndexStatus {
  coverage?: FileSourceCoverage[];
  suggested: string;
  defaultModel?: string;
  semantic: boolean;
  policy: FilePolicy | null;
  vendor: string;
  available: boolean;
  vision: boolean;
  downloading: boolean;
  files: number;
  pages: number;
  completed: number;
  failed: number;
  used: number;
  message: string;
}
export interface FilePageDetails {
  evidence: FileEvidence | null;
  state: string;
  pageCount: number;
  chunks: { field: string; text: string; embedded: boolean }[];
}
export const fileLink = (file: Pick<FileMatch, 'id' | 'revision' | 'page'>) =>
  '/knowledge?' + new URLSearchParams({ file: file.id, revision: file.revision, page: String(file.page) }).toString();
