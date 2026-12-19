/**
 * The Attention rules preview (restructure-people-three-tabs D7): what the current rules do to the held incoming
 * messages of the last 7 days. It reads the sections through attentionSql, the one owner of the section rule, and
 * hydrates only the bounded rows it returns. It starts no source read.
 */
import type { Db } from '../index';
import type { AttentionBucket, AttentionPreview, AttentionPreviewItem } from '../../shared/web/attention';
import type { InboxSource } from '../../shared/web/sourceInspection';
import { inspectionRowsForIds } from '../source/sourceInspection';
import { attentionParams, attentionPolicy, attentionSql, senderLevels } from './inboxAttention';
import { INBOX_TABLE, listWhere, visibleInboxAccounts } from './inboxMembership';
import { readStateParams } from './recordReadState';

export const PREVIEW_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** How many of the newest rows the renderer compares before and after a change. */
export const PREVIEW_BUCKET_CAP = 2000;

interface PreviewRow {
  id: string;
  at: number;
  source: InboxSource;
  accountId: string;
  bucket: AttentionBucket;
}

export function attentionPreview(
  db: Db,
  opts: { now: number; limit: 3 | 50; cursor?: string; ids?: string[] },
  cap = PREVIEW_BUCKET_CAP,
): AttentionPreview {
  const now = opts.now,
    windowStart = now - PREVIEW_WINDOW_MS;
  let after: [number, string] | null = null;
  if (opts.cursor !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(opts.cursor);
    } catch {
      throw Error('invalid-preview-cursor');
    }
    if (
      !Array.isArray(parsed) ||
      parsed.length !== 2 ||
      !Number.isSafeInteger(parsed[0]) ||
      typeof parsed[1] !== 'string'
    )
      throw Error('invalid-preview-cursor');
    after = parsed as [number, string];
  }
  const policy = attentionPolicy(db),
    params = attentionParams(db, now);
  const rows: PreviewRow[] = [];
  for (const account of visibleInboxAccounts(db)) {
    const { id, source } = account,
      sender = senderLevels(db, [account]),
      sql = attentionSql(db, source, policy, sender.sql);
    const found = db
      .prepare(
        `SELECT m.record_id id,m.timestamp at,${sql.muted} muted,${sql.waiting} waiting,${sql.doneHidden} doneHidden
   FROM ${INBOX_TABLE[source]} m
   WHERE ${listWhere(source, {
     unread: false,
     where: `${sql.candidate} AND ${sql.incoming} AND m.timestamp>=@previewStart AND m.timestamp<=@previewEnd`,
   })}`,
      )
      .all({
        ...readStateParams(id, now),
        ...params,
        ...sender.params,
        previewStart: windowStart,
        previewEnd: now,
      }) as Array<{ id: string; at: number; muted: number; waiting: number; doneHidden: number }>;
    for (const row of found) {
      // A done message that would wait is in no section (add-inbox-priorities D6), so the preview omits it.
      if (!row.muted && row.doneHidden) continue;
      rows.push({
        id: row.id,
        at: row.at,
        source,
        accountId: id,
        bucket: row.muted ? 'muted' : row.waiting ? 'attention' : 'caught-up',
      });
    }
  }
  // Newest first; the id settles equal instants so a continuation never repeats or skips a row.
  rows.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const counts: Record<AttentionBucket, number> = { attention: 0, 'caught-up': 0, muted: 0 };
  for (const row of rows) counts[row.bucket]++;
  let picked: PreviewRow[],
    nextCursor: string | null = null;
  if (opts.ids) {
    const wanted = new Set(opts.ids.slice(0, 50));
    picked = rows.filter((row) => wanted.has(row.id));
  } else {
    const rest = after
      ? rows.filter((row) => row.at < after![0] || (row.at === after![0] && row.id > after![1]))
      : rows;
    picked = rest.slice(0, opts.limit);
    const last = picked.at(-1);
    if (rest.length > picked.length && last) nextCursor = JSON.stringify([last.at, last.id]);
  }
  return {
    windowStart,
    counts,
    buckets: rows.slice(0, cap).map((row) => [row.id, row.bucket]),
    capped: rows.length > cap,
    items: hydrate(db, picked, now),
    nextCursor,
  };
}

/** Headers and previews for the bounded returned rows only, read per account. */
function hydrate(db: Db, picked: readonly PreviewRow[], now: number): AttentionPreviewItem[] {
  const byAccount = new Map<string, PreviewRow[]>();
  for (const row of picked) byAccount.set(row.accountId, [...(byAccount.get(row.accountId) ?? []), row]);
  const facts = new Map<string, { senderName: string; snippet: string }>();
  for (const [accountId, group] of byAccount)
    for (const item of inspectionRowsForIds(
      db,
      group[0]!.source,
      accountId,
      group.map((row) => row.id),
      now,
    ))
      facts.set(item.id, {
        senderName: item.from ?? item.label ?? '',
        snippet: item.title ?? item.preview,
      });
  return picked.map((row) => ({
    id: row.id,
    source: row.source,
    accountId: row.accountId,
    at: row.at,
    bucket: row.bucket,
    senderName: facts.get(row.id)?.senderName ?? '',
    snippet: facts.get(row.id)?.snippet ?? '',
  }));
}
