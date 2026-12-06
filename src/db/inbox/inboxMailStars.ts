/** Brief stars on mail (Decision 6): local only, never written to Gmail, Apple Mail or Outlook. */
import type { Db } from '../index';
import { stmt } from '../statements';
import type { InboxConversationRef } from '../../shared/web/inboxConversations';
import { getSourceAccount, getSourceConnection, phaseHidden } from '../source/sourceAccounts';
import { INBOX_HISTORY_INDEX, INBOX_TABLE, inboxHeldWhere } from './inboxMembership';
import { requireSource } from '../../source/contract';

export type MailSource = 'gmail' | 'apple-mail' | 'outlook-mail';
export interface MailStar {
  identityKind: 'native' | 'record';
  identityId: string;
  createdAt: number;
}

const isMail = (source: string): source is MailSource =>
  source === 'gmail' || source === 'apple-mail' || source === 'outlook-mail';

/** Stars or unstars one mail conversation: a thread by its native thread id, a threadless message by its record id. */
export function setMailStar(db: Db, ref: InboxConversationRef, starred: boolean, now = Date.now()): void {
  const source = ref.source;
  requireSource(isMail(source), 'inbox-star-unsupported');
  const table = INBOX_TABLE[source];
  db.transaction(() => {
    requireSource(getSourceAccount(db, ref.accountId).source === source, 'account-mismatch');
    requireSource(!phaseHidden(getSourceConnection(db, ref.accountId).phase), 'inbox-account-removing');
    if (!starred) {
      stmt(db, 'DELETE FROM inbox_mail_stars WHERE account_id=? AND identity_kind=? AND identity_id=?').run(
        ref.accountId,
        ref.identity.kind,
        ref.identity.id,
      );
      // gstack-shortcut(dec-mail-star-record-key): a star placed while the message had no thread id stays keyed by
      // its record; once the thread id arrives the row shows the thread, so unstarring the thread removes those too.
      if (ref.identity.kind === 'native')
        stmt(
          db,
          `DELETE FROM inbox_mail_stars WHERE account_id=@account AND identity_kind='record'
            AND identity_id IN (SELECT m.record_id FROM ${table} m WHERE m.account_id=@account AND m.thread_id=@thread)`,
        ).run({ account: ref.accountId, thread: ref.identity.id });
      return;
    }
    // Only what Inbox can show takes a star: a live record and, for Outlook, a message in a held folder.
    const column = ref.identity.kind === 'native' ? 'thread_id' : 'record_id';
    requireSource(
      stmt(
        db,
        `SELECT 1 ok FROM ${table} m WHERE m.account_id=? AND m.${column}=? AND ${inboxHeldWhere(source)} LIMIT 1`,
      ).get(ref.accountId, ref.identity.id),
      'inbox-star-target-missing',
    );
    stmt(
      db,
      `INSERT INTO inbox_mail_stars(account_id,source,identity_kind,identity_id,created_at) VALUES(?,?,?,?,?)
        ON CONFLICT DO NOTHING`,
    ).run(ref.accountId, source, ref.identity.kind, ref.identity.id, now);
  }).immediate();
}

export function listMailStars(db: Db, accountId: string): MailStar[] {
  return stmt(
    db,
    `SELECT identity_kind identityKind,identity_id identityId,created_at createdAt FROM inbox_mail_stars
      WHERE account_id=? ORDER BY identity_kind,identity_id`,
  ).all(accountId) as MailStar[];
}

/**
 * Record ids under `@account` that carry a Brief mail star: a starred thread's messages, and starred messages by record.
 * It may repeat an id and name records that are not live: use it only inside `IN (...)`/`EXISTS` beside the caller's
 * own liveness and scope filters, never as a row source.
 */
export function mailStarSql(source: MailSource): string {
  const table = INBOX_TABLE[source];
  // CROSS JOIN keeps the account's few thread stars outermost, each seeking its thread; a plain JOIN let SQLite walk
  // every message of the account down the history index and probe the stars for each.
  return `SELECT t.record_id FROM inbox_mail_stars b CROSS JOIN ${table} t INDEXED BY ${INBOX_HISTORY_INDEX[source]}
      ON t.account_id=b.account_id AND t.thread_id=b.identity_id
    WHERE b.account_id=@account AND b.identity_kind='native'
    UNION ALL SELECT b.identity_id FROM inbox_mail_stars b WHERE b.account_id=@account AND b.identity_kind='record'`;
}
