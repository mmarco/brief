/**
 * Content's reader reads (src/db/readerReads.ts): per-source coverage, the
 * paged list, a record's media manifest, and Delete from Brief's readonly
 * preview, cleanup readback and the bounded upgrade's progress
 * (retain-deleted-source-records).
 */
import type { Db } from './index';
import { count, page, type ReaderReads } from './readerReads';
import {
  inspectionSummaries,
  listInspectedContent,
  readAccountContent,
  inspectContent,
} from './source/sourceInspection';
import { readContentMedia } from './contentMedia';
import { previewRecordDeletion, recordPurgeProgress } from './source/sourceRecordPurge';
import { sourceVersionBackfillStatus } from './source/sourceVersionBackfill';
import { emailOriginalSource } from './email-original/emailOriginalReads';

export const contentReads = {
  inspectContent: page(inspectContent),
  emailOriginalSource: page(emailOriginalSource),
  readContentMedia: page(readContentMedia),
  // The reader's own clock: no caller can send a `now`.
  inspectionSummaries: count((db: Db) => inspectionSummaries(db)),
  listInspectedContent: page((db: Db, request: Parameters<typeof listInspectedContent>[1]) =>
    listInspectedContent(db, request),
  ),
  readAccountContent: page((db: Db, request: Parameters<typeof readAccountContent>[1]) =>
    readAccountContent(db, request),
  ),
  sourceRecordDeletePreview: page((db: Db, request: { recordId: string }) =>
    previewRecordDeletion(db, request.recordId),
  ),
  sourceRecordPurgeProgress: page((db: Db, request: { recordId: string }) => recordPurgeProgress(db, request.recordId)),
  sourceVersionBackfillStatus: count((db: Db) => sourceVersionBackfillStatus(db)),
} satisfies ReaderReads;
