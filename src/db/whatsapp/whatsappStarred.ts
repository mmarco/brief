/** WhatsApp starred-message facts beside records (consolidate-inbox-filters, Decision 10). */
import { createHash } from 'node:crypto';
import type { Db } from '../index';
import { getSourceConnection } from '../source/sourceAccounts';
import { stmt } from '../statements';
import { whatsappStoreFor } from './whatsappAccounts';

/** Stars are known once a complete walk of wacli's `starred` table was published; until then they are unknown, never none. */
export function whatsappStarredKnown(db: Db, accountId: string): boolean {
  return !!stmt(db, 'SELECT 1 ok FROM whatsapp_starred_state WHERE account_id=?').get(accountId);
}

/** One starred message as Brief keeps it: `starredAt` in Unix milliseconds. */
export interface WhatsappStarredFact {
  chatJid: string;
  msgId: string;
  starredAt: number;
}

/**
 * A row of wacli's `starred` table as a fact. wacli writes `starred_at` in Unix SECONDS, like `messages.ts`
 * (the source mapper's `seconds`); Brief keeps milliseconds. A malformed row is null, never guessed, so the
 * caller can treat its walk as unvalidated and publish nothing.
 */
export function whatsappStarredFact(row: {
  chat_jid: string;
  msg_id: string;
  starred_at: number;
}): WhatsappStarredFact | null {
  if (typeof row.chat_jid !== 'string' || row.chat_jid === '' || typeof row.msg_id !== 'string' || row.msg_id === '')
    return null;
  if (!Number.isSafeInteger(row.starred_at) || row.starred_at <= 0) return null;
  return { chatJid: row.chat_jid, msgId: row.msg_id, starredAt: row.starred_at * 1000 };
}

const factKey = (chatJid: string, msgId: string): string => `${chatJid}\u0000${msgId}`;

/**
 * Publish one COMPLETE walk of wacli's starred table (a partial walk never calls this). Fenced like the native
 * chat preferences (connection enabled, generation, store epoch, not aborted). It writes only the difference
 * (delete a star gone, insert a new one, update a changed `starred_at`) and records "known" once, on the first
 * publish: migration 070's star-generation triggers bump the account's Inbox revision on ANY write to these
 * tables, so an unchanged check must write no row (Review Focus 2).
 */
export function publishWhatsappStarred(
  db: Db,
  req: {
    accountId: string;
    generation: number;
    storeEpoch: string;
    rows: readonly WhatsappStarredFact[];
    aborted?: boolean;
    now?: number;
  },
): 'published' | 'stale-whatsapp-request' {
  return db
    .transaction((): 'published' | 'stale-whatsapp-request' => {
      const connection = getSourceConnection(db, req.accountId);
      if (
        req.aborted === true ||
        !connection.enabled ||
        connection.generation !== req.generation ||
        whatsappStoreFor(db, req.accountId)?.store_epoch !== req.storeEpoch
      )
        return 'stale-whatsapp-request';
      const next = new Map(req.rows.map((r) => [factKey(r.chatJid, r.msgId), r]));
      const held = stmt(
        db,
        'SELECT chat_jid chatJid,msg_id msgId,starred_at starredAt FROM whatsapp_starred_messages WHERE account_id=?',
      ).all(req.accountId) as WhatsappStarredFact[];
      for (const r of held) {
        const key = factKey(r.chatJid, r.msgId);
        const want = next.get(key);
        next.delete(key);
        if (!want)
          stmt(db, 'DELETE FROM whatsapp_starred_messages WHERE account_id=? AND chat_jid=? AND msg_id=?').run(
            req.accountId,
            r.chatJid,
            r.msgId,
          );
        else if (want.starredAt !== r.starredAt)
          stmt(
            db,
            'UPDATE whatsapp_starred_messages SET starred_at=? WHERE account_id=? AND chat_jid=? AND msg_id=?',
          ).run(want.starredAt, req.accountId, r.chatJid, r.msgId);
      }
      const insert = stmt(
        db,
        'INSERT INTO whatsapp_starred_messages(account_id,chat_jid,msg_id,starred_at) VALUES(?,?,?,?)',
      );
      for (const r of next.values()) insert.run(req.accountId, r.chatJid, r.msgId, r.starredAt);
      if (!whatsappStarredKnown(db, req.accountId))
        stmt(db, 'INSERT INTO whatsapp_starred_state(account_id,acquired_at) VALUES(?,?)').run(
          req.accountId,
          req.now ?? Date.now(),
        );
      return 'published';
    })
    .immediate();
}

/** Changes exactly when the account's stored starred set or its known state changes. */
export function whatsappStarredSignature(db: Db, accountId: string): string {
  const rows = stmt(
    db,
    'SELECT chat_jid chatJid,msg_id msgId,starred_at starredAt FROM whatsapp_starred_messages WHERE account_id=? ORDER BY chat_jid,msg_id',
  ).all(accountId);
  return createHash('sha256')
    .update(JSON.stringify([whatsappStarredKnown(db, accountId), rows]))
    .digest('base64url');
}
