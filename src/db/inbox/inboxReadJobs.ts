/**
 * Which chat-mark-read jobs are Inbox's Mark all read (consolidate-inbox-filters D9): the job table is shared
 * with Chat, and an Inbox job's accepted scope is `{ inbox: <source choice> }` (snapshotInboxReadJob).
 */
import type { Db } from '../index';
import { stmt } from '../statements';

export function isInboxReadJob(db: Db, id: string): boolean {
  return !!stmt(
    db,
    "SELECT 1 ok FROM chat_mark_read_jobs WHERE id=? AND json_valid(scope_json) AND json_type(scope_json,'$.inbox')='object'",
  ).get(id);
}
