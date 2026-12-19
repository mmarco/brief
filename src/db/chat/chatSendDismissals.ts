/**
 * Which send parts a conversation leaves out (messaging-polish D9). A row hides one part of a send from Brief: the
 * user dismissed a Not sent or Not confirmed part (`user`), or the part existed before conversations showed sends
 * (`upgrade`, written by migration 131). Nothing here reads or changes a send store, so a dismissal never sends,
 * cancels or changes a part and never releases a draft.
 */
import type { Db } from '../index';
import type { SourceKind } from '../../shared/web/sourceDescriptors';
import type { ChatSendDismissal } from '../../shared/web/chat';

/** Hide one send part. A part already hidden keeps its first row and reason. */
export function dismissChatSend(db: Db, input: { source: SourceKind; operationId: string }): void {
  db.prepare(
    `INSERT INTO chat_send_dismissals(source,operation_id,dismissed_at,reason) VALUES(?,?,?,'user')
     ON CONFLICT(source,operation_id) DO NOTHING`,
  ).run(input.source, input.operationId, Date.now());
}

/** The ids among `operationIds` that are hidden for `source`. */
export function dismissedChatSends(db: Db, source: SourceKind, operationIds: readonly string[]): Set<string> {
  if (!operationIds.length) return new Set();
  const rows = db
    .prepare(
      `SELECT operation_id FROM chat_send_dismissals
       WHERE source=? AND operation_id IN (SELECT value FROM json_each(?))`,
    )
    .pluck()
    .all(source, JSON.stringify(operationIds)) as string[];
  return new Set(rows);
}

/** The reader read behind the `dismissedChatSends` request: each hidden part among `operationIds`, with its reason. */
export function listDismissedChatSends(
  db: Db,
  input: { source: SourceKind; operationIds: string[] },
): ChatSendDismissal[] {
  if (!input.operationIds.length) return [];
  return db
    .prepare(
      `SELECT operation_id AS operationId, reason FROM chat_send_dismissals
       WHERE source=? AND operation_id IN (SELECT value FROM json_each(?))`,
    )
    .all(input.source, JSON.stringify(input.operationIds)) as ChatSendDismissal[];
}
