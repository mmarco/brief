import { stmt } from '../statements';
import type { Db } from '../index';
import { inboxReadBounds } from '../../shared/web/inboxDateRange';

/** Reserve the newest ten, then walk the rest by a stable tuple, even after a purge. */
export function mailReadPage(
  source: 'gmail' | 'outlook-mail',
  db: Db,
  account: string,
  after: string,
  limit: number,
  now: number,
  lower: number,
): Array<{ id: string; nativeKey: string; messageId: string; cursor: string }> {
  const { from: cutoff, before } = inboxReadBounds(now);
  const from = Math.max(cutoff, lower);
  const table = source === 'gmail' ? 'gmail_messages' : 'outlook_mail_messages';
  const recent = Math.min(10, Math.floor(limit * 0.4));
  const read = (time: number, id: string, size: number) =>
    stmt(
      db,
      `SELECT m.record_id id,r.native_key nativeKey,m.message_id messageId,m.timestamp atMs
 FROM ${table} m JOIN source_records r ON r.id=m.record_id
 WHERE m.account_id=? AND m.provider_inbox=1 ${source === 'gmail' ? '' : 'AND m.held=1'} AND r.state='live'
 AND coalesce(m.timestamp,-8640000000000001)>=? AND coalesce(m.timestamp,-8640000000000001)<? AND (coalesce(m.timestamp,-8640000000000001),m.record_id)<(?,?)
 ORDER BY coalesce(m.timestamp,-8640000000000001) DESC,m.record_id DESC LIMIT ?`,
    ).all(account, from, before, time, id, size) as {
      id: string;
      nativeKey: string;
      messageId: string;
      atMs: number;
    }[];
  const head = read(before, '', recent);
  const edge = head.at(-1);
  const tuple = /^v1:(\d+):(.+)$/.exec(after);
  const time = tuple
    ? Number(tuple[1])
    : after
      ? stmt(db, `SELECT timestamp FROM ${table} WHERE account_id=? AND record_id=?`).pluck().get(account, after)
      : undefined;
  const key = tuple?.[2] ?? after;
  const valid =
    typeof time === 'number' &&
    time >= from &&
    time < before &&
    (!edge || time < edge.atMs || (time === edge.atMs && key < edge.id));
  const size = limit - head.length;
  const rest = read(valid ? time : (edge?.atMs ?? before), valid ? key : (edge?.id ?? ''), size + 1);
  const rows = [...head, ...rest.slice(0, size)];
  return rows.map(({ id, nativeKey, messageId, atMs }, i) => ({
    id,
    nativeKey,
    messageId,
    cursor: i === rows.length - 1 && rest.length > size ? `v1:${atMs}:${id}` : '',
  }));
}
