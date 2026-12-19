import type { Db } from '../index';
import { attentionPolicy, attentionSql } from '../inbox/inboxAttention';
import { INBOX_TABLE } from '../inbox/inboxMembership';
import { ownAddresses } from '../contacts/ownAddresses';
import { FILE_SOURCES, type FileSourceKind } from '../../shared/web/fileIndex';

// Use the per-record rule. A lookback includes held mail outside the current
// Inbox page and all enabled accounts, regardless of the selected account mode.
export function allowedByAttention(db: Db, source?: FileSourceKind) {
  const policy = attentionPolicy(db);
  const sources = source ? [source] : FILE_SOURCES;
  const tests = sources.map((s) => {
    if (s === 'added') return "f.source='added'";
    const muted = attentionSql(db, s, policy).muted;
    return `(f.source='${s}' AND EXISTS(SELECT 1 FROM ${INBOX_TABLE[s]} m WHERE m.record_id=f.record_id AND NOT ${muted}))`;
  });
  return '(' + tests.join(' OR ') + ')';
}
export function fileAttentionParams(db: Db) {
  return {
    attentionNow: String(Date.now()),
    attentionOwn: JSON.stringify([...new Set(ownAddresses(db).map((a) => a.trim().toLowerCase()))]),
  };
}
