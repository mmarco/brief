/** Earlier held Slack turns permitted as evidence for one priority decision. */
import type { Db } from '../index';
import { getSourceRecord } from '../source/sourceRecords';
import { readProvenancedRetrievalSource } from '../source/sourceRetrieval';
import { documentTitle, indexFields } from '../rag/indexer';
import { attentionParams, attentionSql } from './inboxAttention';

const WINDOW_MICROS = 168n * 60n * 60n * 1_000_000n;
const MAX_TURNS = 20;

interface SlackRow {
  itemId: string;
  accountId: string;
  conversationId: string;
  conversationKind: 'im' | 'mpim' | 'channel' | 'private';
  ts: string;
  threadTs: string | null;
  timestamp: number;
  direction: 'incoming' | 'outgoing';
}

function nativeMicros(ts: string): bigint | null {
  const match = /^(\d+)\.(\d{1,6})$/.exec(ts);
  return match ? BigInt(match[1]!) * 1_000_000n + BigInt(match[2]!.padEnd(6, '0')) : null;
}

function readableText(db: Db, itemId: string): string | null {
  const record = getSourceRecord(db, itemId);
  if (!record || record.state !== 'live') return null;
  const read = readProvenancedRetrievalSource(db, record);
  if (!read || read.sourceStatus.state !== 'current') return null;
  const text = [documentTitle(read), read.body || read.preview, indexFields(read).participants]
    .filter((part) => part.trim())
    .join('\n\n')
    .trim();
  return text || null;
}

export interface SlackPriorityHistoryTurn {
  itemId: string;
  text: string;
  outgoing: boolean;
}

export function readSlackPriorityHistory(
  db: Db,
  itemId: string,
  includeSentReplies: boolean,
  onlyIds?: readonly string[],
  now = Date.now(),
): SlackPriorityHistoryTurn[] {
  if (onlyIds && !onlyIds.length) return [];
  const muted = attentionSql(db, 'slack').muted;
  const params = attentionParams(db, now);
  const target = db
    .prepare(
      `SELECT m.record_id itemId,m.account_id accountId,m.conversation_id conversationId,
      m.conversation_kind conversationKind,m.ts,m.thread_ts threadTs,m.timestamp,m.direction
    FROM slack_messages m
    JOIN source_records r ON r.id=m.record_id AND r.state='live'
    JOIN source_connections c ON c.account_id=m.account_id AND c.phase NOT IN ('disconnecting','deleting')
    WHERE m.record_id=@itemId AND m.direction='incoming' AND m.system=0 AND NOT ${muted}
      AND NOT EXISTS (SELECT 1 FROM source_record_lifecycle l WHERE l.record_id=m.record_id AND l.state<>'current')`,
    )
    .get({ ...params, itemId }) as SlackRow | undefined;
  if (!target) return [];
  const targetMicros = nativeMicros(target.ts);
  if (targetMicros === null) return [];
  const reply = target.threadTs !== null && target.threadTs !== target.ts;
  if (!reply && target.conversationKind !== 'im') return [];
  const scope = reply ? '(m.ts=@threadTs OR m.thread_ts=@threadTs)' : 'm.thread_ts IS NULL';
  const earliest = targetMicros - WINDOW_MICROS;
  const rows = db
    .prepare(
      `SELECT m.record_id itemId,m.ts,m.direction
    FROM slack_messages m
    JOIN source_records r ON r.id=m.record_id AND r.state='live'
    WHERE m.account_id=@accountId AND m.conversation_id=@conversationId AND ${scope}
      AND m.system=0 AND (m.direction='incoming' OR (@includeSent=1 AND m.direction='outgoing'))
      AND m.timestamp>=@lowerTimestamp AND m.timestamp<=@targetTimestamp
      AND NOT ${muted}
      AND NOT EXISTS (SELECT 1 FROM source_record_lifecycle l WHERE l.record_id=m.record_id AND l.state<>'current')
      ${onlyIds ? 'AND m.record_id IN (SELECT value FROM json_each(@onlyIds))' : ''}
      ORDER BY m.timestamp DESC,m.ts DESC,m.record_id`,
    )
    .iterate({
      ...params,
      accountId: target.accountId,
      conversationId: target.conversationId,
      threadTs: target.threadTs,
      includeSent: includeSentReplies ? 1 : 0,
      lowerTimestamp: Number(earliest / 1_000_000n) * 1000,
      targetTimestamp: Number(targetMicros / 1_000_000n) * 1000 + 999,
      ...(onlyIds ? { onlyIds: JSON.stringify(onlyIds) } : {}),
    }) as Iterable<Pick<SlackRow, 'itemId' | 'ts' | 'direction'>>;
  const result: SlackPriorityHistoryTurn[] = [];
  // The conversation-time index streams the newest millisecond first. Slack's fractional
  // digits break ties within each millisecond; compare microseconds at both boundaries.
  for (const row of rows) {
    const micros = nativeMicros(row.ts);
    if (micros === null || micros >= targetMicros || micros < earliest) continue;
    const text = readableText(db, row.itemId);
    if (!text) continue;
    result.push({ itemId: row.itemId, text, outgoing: row.direction === 'outgoing' });
    if (result.length === MAX_TURNS) break;
  }
  return result.reverse();
}
