import type { FileEvidence, FileMatch } from '../../shared/web/fileIndex';
import { fileCitationId } from '../../shared/web/fileCitation';

const FIELD_LIMIT = 4000;
const bounded = (value: string): string => value.slice(0, FIELD_LIMIT);

export interface SentFile {
  evidence: FileEvidence;
  /** Exact JSON object sent to the model for this page. */
  sentText: string;
}

export function fileMatchForTool(file: FileMatch): FileMatch & { cite: string } {
  return {
    id: file.id,
    revision: file.revision,
    page: file.page,
    pageCount: file.pageCount,
    title: file.title,
    source: file.source,
    recordId: file.recordId,
    accountId: file.accountId,
    snippet: bounded(file.snippet),
    matchedBy: file.matchedBy,
    pages: file.pages.slice(0, 20),
    cite: `{{cite:${fileCitationId(file.id, file.revision, file.page)}}}`,
  };
}

export function filePageForTool(file: FileEvidence): ReturnType<typeof fileMatchForTool> & {
  nativeText: string;
  ocr: string;
  description: string;
  model: string;
  status: string;
} {
  return {
    ...fileMatchForTool(file),
    nativeText: bounded(file.nativeText),
    ocr: bounded(file.ocr),
    description: bounded(file.description),
    model: file.model,
    status: file.status,
  };
}
