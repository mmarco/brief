import { chatUnreadStartSql } from '../../inbox/chatUnreadStarts';

/** Brief's explicit read choice takes precedence over a source's unread fact. */
export function withLocalReadChoice(
  provider: string,
  eligible = 'm.timestamp>=@readFrom AND m.timestamp<@readBefore',
): string {
  return `(CASE WHEN ${eligible} THEN CASE (SELECT rs.read FROM record_read_state rs WHERE rs.record_id=m.record_id) WHEN 1 THEN 0 WHEN 0 THEN 1 ELSE coalesce(${provider},0) END ELSE 0 END)`;
}

/**
 * Verified source evidence takes precedence over the fixed start for incoming messages.
 */
export function chatStartProviderUnreadSql(incoming: string, useStart = true): string {
  return `(${incoming} AND coalesce((SELECT 1-o.read FROM chat_read_observations o WHERE o.record_id=m.record_id),${useStart ? `m.timestamp>=${chatUnreadStartSql('m.account_id')}` : '0'}))`;
}
