import { inboxReadBounds } from '../../shared/web/inboxDateRange';
import { stmt } from '../statements';
import type { Db } from '../index';

export function expireChatReads(db: Db, accountId: string, now: number): void {
  const { from } = inboxReadBounds(now);
  stmt(
    db,
    `DELETE FROM chat_read_observations WHERE record_id IN (
 SELECT o.record_id FROM chat_read_observations o JOIN imessage_messages m USING(record_id) WHERE o.account_id=? AND m.timestamp<?
 UNION ALL SELECT o.record_id FROM chat_read_observations o JOIN whatsapp_messages m USING(record_id) WHERE o.account_id=? AND m.timestamp<?
 UNION ALL SELECT o.record_id FROM chat_read_observations o JOIN teams_messages m USING(record_id) WHERE o.account_id=? AND m.timestamp<? LIMIT 250)`,
  ).run(accountId, from, accountId, from, accountId, from);
}

/** Call inside the source's generation-fenced transaction. A provider observation never sets a local choice. */
export function observeChatRead(
  db: Db,
  accountId: string,
  recordId: string,
  read: boolean,
  observedAt: number,
  now = Date.now(),
): boolean {
  const { from, before } = inboxReadBounds(now);
  return (
    stmt(
      db,
      `INSERT INTO chat_read_observations(record_id,account_id,read,observed_at)
    SELECT id,account_id,?,? FROM source_records WHERE id=? AND account_id=? AND state='live' AND (EXISTS(SELECT 1 FROM imessage_messages m WHERE m.record_id=source_records.id AND m.timestamp>=? AND m.timestamp<? AND m.direction='incoming') OR EXISTS(SELECT 1 FROM whatsapp_messages m WHERE m.record_id=source_records.id AND m.timestamp>=? AND m.timestamp<? AND m.direction='incoming' AND m.deleted_at IS NULL)
 OR EXISTS(SELECT 1 FROM teams_messages m WHERE m.record_id=source_records.id AND m.timestamp>=? AND m.timestamp<? AND m.direction='incoming' AND m.payload IS NOT NULL))
    ON CONFLICT(record_id) DO UPDATE SET read=excluded.read,observed_at=excluded.observed_at
    WHERE excluded.observed_at>chat_read_observations.observed_at`,
    ).run(Number(read), observedAt, recordId, accountId, from, before, from, before, from, before).changes === 1
  );
}
