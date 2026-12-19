/**
 * Threads (broaden-ask-tools): a mail thread (Gmail, Apple Mail, by the
 * provider's thread key), a chat (iMessage, WhatsApp; direct or group) or a
 * Slack conversation (a channel, private channel, DM or group DM; a reply
 * thread inside it is not a thread of its own), within one source account. The ONE owner of a record's thread key, which
 * the rag projector stores on `rag_documents.thread_key` (migration 054) so
 * Ask can scope, list and count threads from the index alone.
 *
 * The key is opaque: a hash of the account, the source and the provider's
 * key, so it never reveals the provider's key, two accounts never share one,
 * and it stays the same across revisions and reimports of the account.
 */
import { createHash } from 'node:crypto';
import type { RetrievalRead } from '../shared/web/sourceRetrieval';
import type { Db } from './index';
import { sourceEligibleSql } from './source/sourceRetrieval';
import { assertNever } from '../shared/web/assertNever';

/** A record's thread, as the rag index stores it. */
export interface RecordThread {
  key: string;
  name: string | null;
}

export function threadKeyOf(accountId: string, source: string, providerKey: string): string {
  return `t:${createHash('sha256').update(`${accountId}\0${source}\0${providerKey}`).digest('hex').slice(0, 16)}`;
}

/** The record's thread, or null when it belongs to none (no provider key, or a source without threads). */
export function threadOf(read: Pick<RetrievalRead, 'accountId' | 'metadata'>): RecordThread | null {
  const m = read.metadata;
  switch (m.source) {
    case 'imessage':
    case 'whatsapp':
      return m.chatKey
        ? { key: threadKeyOf(read.accountId, m.source, m.chatKey), name: m.chatName.trim() || null }
        : null;
    case 'gmail':
    case 'outlook-mail':
    case 'apple-mail':
      return m.threadKey ? { key: threadKeyOf(read.accountId, m.source, m.threadKey), name: null } : null;
    case 'slack':
      // A profile card belongs to no conversation.
      return m.record === 'message'
        ? { key: threadKeyOf(read.accountId, m.source, m.chatKey), name: m.chatName.trim() || null }
        : null;
    case 'teams':
      return { key: threadKeyOf(read.accountId, m.source, m.chatKey), name: m.chatName.trim() || null };
    case 'apple-notes':
    case 'obsidian':
    case 'apple-calendar':
    case 'google-calendar':
    case 'google-drive':
    case 'apple-contacts':
    case 'google-contacts':
      return null;
    default:
      return assertNever(m);
  }
}

/**
 * A record's Slack reply chain (add-ask-attention-filters): a thread parent and
 * its replies within one conversation, which `threadOf` deliberately folds into
 * the conversation. Opaque like a thread key (`rt:` and the same salted hash
 * over the account, the source and the reader's `replyThreadKey`), so it never
 * reveals Slack's identifiers, two accounts never share one, and it stays the
 * same across revisions and reimports. Null for a message outside a chain, a
 * profile card and every other source. The rag projector stores it on
 * `rag_documents.reply_thread_key` (migration 059).
 */
export function replyThreadOf(read: Pick<RetrievalRead, 'accountId' | 'metadata'>): string | null {
  const m = read.metadata;
  if (m.source !== 'slack' || m.record !== 'message' || m.replyThreadKey === null) return null;
  return `rt:${createHash('sha256').update(`${read.accountId}\0${m.source}\0${m.replyThreadKey}`).digest('hex').slice(0, 16)}`;
}

/** Whether any current document belongs to the reply chain (an ID the tools issued, still indexed). */
export function replyThreadExists(db: Db, replyThreadKey: string): boolean {
  return !!db.prepare('SELECT 1 FROM rag_documents WHERE reply_thread_key=? LIMIT 1').get(replyThreadKey);
}

/** The stored reply chain of each indexed record that has one, for results built from engine hits or listings. */
export function replyThreadKeysOf(db: Db, recordIds: readonly string[]): Map<string, string> {
  const ids = [...new Set(recordIds)];
  if (!ids.length) return new Map();
  const rows = db
    .prepare(
      `SELECT record_id,reply_thread_key FROM rag_documents WHERE reply_thread_key IS NOT NULL AND record_id IN (${ids.map(() => '?').join(',')})`,
    )
    .all(...ids) as { record_id: string; reply_thread_key: string }[];
  return new Map(rows.map((r) => [r.record_id, r.reply_thread_key]));
}

/** Whether any current document belongs to the thread (an ID the tools issued, still indexed). */
export function threadExists(db: Db, threadKey: string): boolean {
  return !!db.prepare('SELECT 1 FROM rag_documents WHERE thread_key=? LIMIT 1').get(threadKey);
}

/** The stored thread of each indexed record, for results built from engine hits. */
export function threadKeysOf(db: Db, recordIds: readonly string[]): Map<string, string> {
  const ids = [...new Set(recordIds)];
  if (!ids.length) return new Map();
  const rows = db
    .prepare(
      `SELECT record_id,thread_key FROM rag_documents WHERE thread_key IS NOT NULL AND record_id IN (${ids.map(() => '?').join(',')})`,
    )
    .all(...ids) as { record_id: string; thread_key: string }[];
  return new Map(rows.map((r) => [r.record_id, r.thread_key]));
}

/**
 * The record a Slack thread reply replies to, when that parent is imported,
 * current and eligible; null for anything else (a parent outside the window,
 * a message that is not a reply, another source).
 */
export function slackReplyParent(db: Db, recordId: string): string | null {
  const row = db
    .prepare(
      `SELECT p.record_id FROM slack_messages m
    JOIN slack_messages p ON p.account_id=m.account_id AND p.conversation_id=m.conversation_id AND p.ts=m.thread_ts
    JOIN source_records r ON r.id=p.record_id JOIN source_connections c ON c.account_id=r.account_id
    WHERE m.record_id=? AND m.thread_ts IS NOT NULL AND m.thread_ts<>m.ts AND ${sourceEligibleSql('r', 'c', 'retrieval')}`,
    )
    .get(recordId) as { record_id: string } | undefined;
  return row?.record_id ?? null;
}
