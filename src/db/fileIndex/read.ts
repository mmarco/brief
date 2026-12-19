import { allowedByAttention, fileAttentionParams } from './attention';
import type { Db } from '../index';
import type { RagScope } from '../../shared/web/ragSearch';
import type { FileEvidence } from '../../shared/web/fileIndex';
import type { KnowledgeFileKey } from '../../shared/web/knowledge';
import { sourceEligibleSql } from '../source/sourceRetrieval';
import { scopedWhere } from '../rag/search';

export function eligibleFiles(db: Db, scope?: RagScope) {
  const fileScope = { ...scope };
  delete fileScope.meetings;
  const where = scopedWhere(db, scope ? fileScope : undefined);
  const local =
    !scope?.sources?.length &&
    !scope?.contactId &&
    !scope?.role &&
    !scope?.group &&
    !scope?.relationship &&
    !scope?.threadKey;
  const params: unknown[] = [fileAttentionParams(db), ...where.params];
  let filter = '';
  if (scope?.from !== undefined) {
    filter += ' AND f.stamp>=?';
    params.push(scope.from);
  }
  if (scope?.to !== undefined) {
    filter += ' AND f.stamp<?';
    params.push(scope.to);
  }
  const kind =
    scope?.mediaKind === 'image'
      ? " AND f.mime LIKE 'image/%'"
      : scope?.mediaKind === 'document'
        ? " AND f.mime='application/pdf'"
        : scope?.mediaKind
          ? ' AND 0'
          : '';
  const sql = `SELECT f.* FROM file_index_files f
 JOIN source_records r ON r.id=f.record_id AND r.revision=f.record_revision
 JOIN rag_documents d ON d.record_id=r.id AND d.revision=r.revision
 JOIN source_connections sc ON sc.account_id=r.account_id AND f.generation=sc.generation AND sc.enabled=1 AND sc.phase='idle'
 WHERE ${sourceEligibleSql('r', 'sc', 'retrieval', db)} AND ${allowedByAttention(db)} ${where.sql} ${kind}
 UNION ALL SELECT f.* FROM file_index_files f JOIN knowledge_added_files a ON a.id=f.added_id
 WHERE a.state='ready' AND a.digest=f.digest AND ${local ? 1 : 0} ${filter} ${kind}`;
  return { sql, params };
}
export function fileCoverage(db: Db, scope?: RagScope) {
  const { sql, params } = eligibleFiles(db, scope);
  const row = db
    .prepare(
      `WITH allowed AS (${sql}) SELECT count(*) files, coalesce(sum(page_count),0) pages,
 coalesce(sum((SELECT count(*) FROM file_index_pages p WHERE p.file_id=f.id AND p.status='ready')),0) ready FROM allowed f`,
    )
    .get(...params) as { files: number; pages: number; ready: number };
  return { ...row, partial: row.pages - row.ready };
}
export function readFileEvidence(
  db: Db,
  id: string,
  revision: string,
  page: number,
  scope?: RagScope,
): FileEvidence | null {
  const { sql, params } = eligibleFiles(db, scope);
  const row = db
    .prepare(
      `SELECT f.id,f.revision,f.title,f.source,f.account_id accountId,f.record_id recordId,f.attachment_id attachmentId,f.added_id addedId,
 f.page_count pageCount,p.page,p.native nativeText,p.ocr,p.description,p.model,p.status,p.indexed_at indexedAt,p.vision IS NOT NULL visual,
 (SELECT count(*) FROM file_index_chunks c WHERE c.page_id=p.id) chunks,
 (SELECT count(*) FROM file_index_chunks c WHERE c.page_id=p.id AND vector IS NOT NULL) embedded
 FROM (${sql}) f JOIN file_index_pages p ON p.file_id=f.id WHERE f.id=? AND f.revision=? AND p.page=?`,
    )
    .get(...params, id, revision, page) as (FileEvidence & { attachmentId: string; addedId: string }) | undefined;
  if (!row) return null;
  const { attachmentId, addedId, ...rest } = row;
  const key: KnowledgeFileKey = row.recordId
    ? { kind: 'attachment', recordId: row.recordId, attachmentId }
    : { kind: 'added', id: addedId };
  return {
    ...rest,
    key,
    visual: !!row.visual,
    matchedBy: 'text',
    pages: [page],
    snippet: (row.nativeText || row.ocr || row.description).slice(0, 300),
  };
}
export function detailsForKey(db: Db, key: KnowledgeFileKey, page: number) {
  const { sql, params } = eligibleFiles(db);
  const row = db
    .prepare(
      `SELECT id,revision,state,reason,page_count FROM (${sql}) f WHERE ${key.kind === 'added' ? 'added_id=?' : 'record_id=? AND attachment_id=?'}`,
    )
    .get(...params, ...(key.kind === 'added' ? [key.id] : [key.recordId, key.attachmentId])) as
    { id: string; revision: string; state: string; reason: string | null; page_count: number } | undefined;
  if (!row) return null;
  const detail = readFileEvidence(db, row.id, row.revision, page);
  const chunks = db
    .prepare(
      'SELECT c.field,c.text,c.vector IS NOT NULL embedded FROM file_index_chunks c JOIN file_index_pages p ON p.id=c.page_id WHERE p.file_id=? AND p.page=? ORDER BY c.id',
    )
    .all(row.id, page) as { field: string; text: string; embedded: number }[];
  return {
    evidence: detail,
    state: row.reason ?? row.state,
    pageCount: row.page_count,
    chunks: chunks.map((c) => ({ ...c, embedded: !!c.embedded })),
  };
}
