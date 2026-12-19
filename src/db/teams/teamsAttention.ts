import type { Db } from '../index';
import { TEAMS_ACCOUNT } from './teamsAccountSql';
import type { AttentionLevel } from '../../shared/web/attention';

export function teamsConversationAttentionOverride(
  db: Db,
  accountKey: string,
  conversation: string,
): AttentionLevel | null {
  const row = db
    .prepare(`SELECT attention FROM teams_conversation_attention WHERE account_id=${TEAMS_ACCOUNT} AND conversation=?`)
    .get(accountKey, conversation) as { attention: AttentionLevel } | undefined;
  return row?.attention ?? null;
}

export function setTeamsConversationAttention(
  db: Db,
  accountKey: string,
  conversation: string,
  level: AttentionLevel | null,
  now: number,
): void {
  if (level !== null && level !== 'always' && level !== 'priorities' && level !== 'never')
    throw Error('invalid-attention-level');
  if (!Number.isSafeInteger(now) || now < 0) throw Error('invalid-attention-time');
  db.transaction(() => {
    const held = db
      .prepare(
        `SELECT 1 FROM teams_conversations WHERE account_id=${TEAMS_ACCOUNT} AND conversation=? AND accessible=1`,
      )
      .get(accountKey, conversation);
    if (!held) throw Error('teams-conversation-missing');
    if (level === null)
      db.prepare(`DELETE FROM teams_conversation_attention WHERE account_id=${TEAMS_ACCOUNT} AND conversation=?`).run(
        accountKey,
        conversation,
      );
    else
      db.prepare(
        `INSERT INTO teams_conversation_attention(account_id,conversation,attention,updated_at) VALUES(${TEAMS_ACCOUNT},?,?,?)
      ON CONFLICT(account_id,conversation) DO UPDATE SET attention=excluded.attention,updated_at=excluded.updated_at`,
      ).run(accountKey, conversation, level, now);
  }).immediate();
}
