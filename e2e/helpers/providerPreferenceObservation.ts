import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';

type ReadSignatures = () => Record<string, string>;

function hashRows(rows: Iterable<readonly unknown[]>): string {
  const hash = createHash('sha256');
  for (const row of rows) hash.update(JSON.stringify(row)).update('\n');
  return hash.digest('hex');
}

/** Freeze acquired conversation keys; later catalog growth cannot mimic a preference change. */
export function slackPreferenceObservation(file: string, accountId: string): ReadSignatures {
  const db = new Database(file, { readonly: true });
  let keys: string[];
  try {
    keys = (
      db
        .prepare(
          'SELECT conversation_id FROM slack_conversations WHERE account_id=? AND preferences_acquired_at IS NOT NULL ORDER BY conversation_id',
        )
        .all(accountId) as Array<{ conversation_id: string }>
    ).map((row) => row.conversation_id);
  } finally {
    db.close();
  }
  if (!keys.length) throw new Error('No acquired Slack conversation preferences to observe');
  return () => {
    const read = new Database(file, { readonly: true });
    try {
      const rows = read
        .prepare(
          `SELECT conversation_id,starred,muted FROM slack_conversations
           WHERE account_id=? AND conversation_id IN (SELECT value FROM json_each(?)) ORDER BY conversation_id`,
        )
        .all(accountId, JSON.stringify(keys)) as Array<{ conversation_id: string; starred: number; muted: number }>;
      if (rows.length !== keys.length) throw new Error('An observed Slack conversation disappeared');
      return {
        slackStars: hashRows(rows.map((row) => [row.conversation_id, row.starred])),
        slackMutes: hashRows(rows.map((row) => [row.conversation_id, row.muted])),
      };
    } finally {
      read.close();
    }
  };
}

/** Track existing chats and exact native stars; a finite mute deadline is a preference fact. */
export function whatsappPreferenceObservation(file: string, accountId: string): ReadSignatures {
  const db = new Database(file, { readonly: true });
  let keys: string[];
  try {
    keys = (
      db.prepare('SELECT chat_jid FROM whatsapp_chats WHERE account_id=? ORDER BY chat_jid').all(accountId) as Array<{
        chat_jid: string;
      }>
    ).map((row) => row.chat_jid);
    if (!db.prepare('SELECT 1 FROM whatsapp_starred_state WHERE account_id=?').get(accountId))
      throw new Error('WhatsApp exact-star acquisition is incomplete');
  } finally {
    db.close();
  }
  if (!keys.length) throw new Error('No acquired WhatsApp chats to observe');
  return () => {
    const read = new Database(file, { readonly: true });
    try {
      const observed = JSON.stringify(keys);
      const mutes = read
        .prepare(
          `SELECT chat_jid,mute_state,mute_until FROM whatsapp_chats
           WHERE account_id=? AND chat_jid IN (SELECT value FROM json_each(?)) ORDER BY chat_jid`,
        )
        .all(accountId, observed) as Array<{ chat_jid: string; mute_state: string | null; mute_until: number | null }>;
      if (mutes.length !== keys.length) throw new Error('An observed WhatsApp chat disappeared');
      const stars = read
        .prepare(
          `SELECT chat_jid,msg_id FROM whatsapp_starred_messages
           WHERE account_id=? AND chat_jid IN (SELECT value FROM json_each(?)) ORDER BY chat_jid,msg_id`,
        )
        .all(accountId, observed) as Array<{ chat_jid: string; msg_id: string }>;
      return {
        whatsappMutes: hashRows(mutes.map((row) => [row.chat_jid, row.mute_state, row.mute_until])),
        whatsappExactStars: hashRows(stars.map((row) => [row.chat_jid, row.msg_id])),
      };
    } finally {
      read.close();
    }
  };
}
