import { chatUnreadStartSql } from '../../inbox/chatUnreadStarts';

/** Brief's explicit read choice takes precedence over a source's unread fact. */
export function withLocalReadChoice(provider: string): string {
  return `(CASE (SELECT rs.read FROM record_read_state rs WHERE rs.record_id=m.record_id) WHEN 1 THEN 0 WHEN 0 THEN 1 ELSE coalesce(${provider},0) END)`;
}

/**
 * iMessage and WhatsApp share one local unread rule: an incoming message dated at or after its account's fixed
 * unread start (chatUnreadStarts.ts). It reads the row's own account, so it holds under any bound account.
 */
export function chatStartProviderUnreadSql(incoming: string): string {
  return `(${incoming} AND m.timestamp>=${chatUnreadStartSql('m.account_id')})`;
}
