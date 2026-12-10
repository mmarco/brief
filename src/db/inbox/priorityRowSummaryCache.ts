/** The latest successful row wording, owned by a source record and Assistant model. */
import type { Db } from '../index';
import { stmt } from '../statements';
import type { PriorityRowSummary } from '../../shared/web/types/priorities';
import { getSourceConnection, phaseHidden } from '../source/sourceAccounts';
import { getSourceRecord, type SourceRecord } from '../source/sourceRecords';
import { readProvenancedRetrievalSource } from '../source/sourceRetrieval';
import {
  PRIORITY_SUMMARY_TEXT_CHARS,
  prioritySummaryBody,
  prioritySummaryBodyDigest,
  prioritySummaryVersion,
} from './priorityRowSummaryBody';

interface CachedRow {
  sourceVersion: string;
  sourceRevision: number;
  currentRevision: number;
  currentVersion: string | null;
  bodyDigest: string;
  summary: string;
  compact: string | null;
}

function currentInput(db: Db, record: SourceRecord): { version: string; bodyDigest: string } | null {
  if (record.state !== 'live') return null;
  const connection = getSourceConnection(db, record.account_id);
  if (phaseHidden(connection.phase)) return null;
  const read = readProvenancedRetrievalSource(db, record);
  if (!read || read.sourceStatus.state !== 'current') return null;
  const body = prioritySummaryBody(read);
  return body === null ? null : { version: prioritySummaryVersion(read), bodyDigest: prioritySummaryBodyDigest(body) };
}

/** Return only current, live wording. A version hit does not read the body again. */
export function readCachedPriorityRowSummaries(
  db: Db,
  items: { id: string; version: string }[],
  modelKey: string,
): PriorityRowSummary[] {
  if (!modelKey || items.length === 0) return [];
  const read = stmt(
    db,
    `SELECT c.source_version sourceVersion,c.source_revision sourceRevision,
      r.revision currentRevision,l.current_version_id currentVersion,
      c.body_digest bodyDigest,c.summary,c.compact
     FROM inbox_priority_row_summaries c
     JOIN source_records r ON r.id=c.record_id AND r.state='live'
     JOIN source_connections sc ON sc.account_id=r.account_id AND sc.phase NOT IN ('deleting','disconnecting')
     LEFT JOIN source_record_lifecycle l ON l.record_id=r.id
     WHERE c.record_id=? AND c.model_key=? AND (l.state IS NULL OR l.state='current')`,
  );
  const summaries: PriorityRowSummary[] = [];
  const seen = new Set<string>();
  for (const { id, version } of items) {
    if (!id || !version || seen.has(id)) continue;
    seen.add(id);
    const row = read.get(id, modelKey) as CachedRow | undefined;
    if (!row) continue;
    const sameCurrentVersion =
      row.sourceVersion === version &&
      row.currentRevision === row.sourceRevision &&
      (row.currentVersion === null || row.currentVersion === version);
    if (!sameCurrentVersion) {
      const record = getSourceRecord(db, id);
      const current = record && currentInput(db, record);
      if (!current || current.version !== version || current.bodyDigest !== row.bodyDigest) continue;
    }
    summaries.push({ id, version, summary: row.summary, ...(row.compact === null ? {} : { compact: row.compact }) });
  }
  return summaries;
}

function validLine(value: string | undefined, max: number): boolean {
  return (
    typeof value === 'string' &&
    value === value.trim() &&
    value.length > 0 &&
    !/[\r\n\u2028\u2029]/u.test(value) &&
    !/(?:…|\.{3})$/u.test(value) &&
    Array.from(value).length <= max
  );
}

/** A late or invalid provider result cannot recreate content after a source edit or local purge. */
export function writeCachedPriorityRowSummaries(
  db: Db,
  summaries: PriorityRowSummary[],
  modelKey: string,
  preparedBodies?: ReadonlyMap<string, string>,
): void {
  if (!modelKey || summaries.length === 0) return;
  const write = stmt(
    db,
    `INSERT INTO inbox_priority_row_summaries
      (record_id,model_key,source_version,source_revision,body_digest,summary,compact)
     VALUES(?,?,?,?,?,?,?)
     ON CONFLICT(record_id,model_key) DO UPDATE SET
      source_version=excluded.source_version,source_revision=excluded.source_revision,
      body_digest=excluded.body_digest,summary=excluded.summary,compact=excluded.compact`,
  );
  const currentVersion = stmt(
    db,
    `SELECT r.revision FROM source_record_lifecycle l
     JOIN source_records r ON r.id=l.record_id AND r.state='live'
     JOIN source_connections sc ON sc.account_id=r.account_id AND sc.phase NOT IN ('deleting','disconnecting')
     WHERE l.record_id=? AND l.state='current' AND l.current_version_id=?`,
  );
  db.transaction(() => {
    for (const summary of summaries) {
      if (
        !summary.id ||
        !summary.version ||
        !validLine(summary.summary, 120) ||
        (summary.compact !== undefined && !validLine(summary.compact, 44))
      )
        continue;
      const record = getSourceRecord(db, summary.id);
      if (!record) continue;
      const preparedBody = preparedBodies?.get(summary.id);
      if (
        preparedBody !== undefined &&
        preparedBody.length > 0 &&
        preparedBody.length <= PRIORITY_SUMMARY_TEXT_CHARS &&
        preparedBody.trimEnd() === preparedBody &&
        currentVersion.get(summary.id, summary.version)
      ) {
        write.run(
          summary.id,
          modelKey,
          summary.version,
          record.revision,
          prioritySummaryBodyDigest(preparedBody),
          summary.summary,
          summary.compact ?? null,
        );
        continue;
      }
      const current = record && currentInput(db, record);
      if (!current || current.version !== summary.version) continue;
      write.run(
        summary.id,
        modelKey,
        summary.version,
        record.revision,
        current.bodyDigest,
        summary.summary,
        summary.compact ?? null,
      );
    }
  }).immediate();
}
