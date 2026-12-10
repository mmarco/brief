/** Local tombstones keep source_records, so their owner removes cached text explicitly. */
import type { Db } from '../index';
import { stmt } from '../statements';

export function removeCachedPriorityRowSummariesOfRecord(db: Db, recordId: string): void {
  stmt(db, 'DELETE FROM inbox_priority_row_summaries WHERE record_id=?').run(recordId);
}
