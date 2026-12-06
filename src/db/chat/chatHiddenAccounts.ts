/**
 * The one write another owner makes to the saved Chat choice (fix-chat-hidden-accounts). It lives apart from
 * chatLocalState.ts so the account deletion owner (source/sourceRetention.ts) can call it without importing the
 * Chat adapters. chatLocalState.ts owns every other read and write of `chat_navigation_state`.
 */
import type { Db } from '../index';

/**
 * The account's data is deleted: its hidden choice goes with it (chat-navigation spec). Deletion keeps the account
 * row and id, and a reconnect reuses them, so a hidden id left here would hide the account when it comes back.
 */
export function forgetChatHiddenAccount(db: Db, accountId: string): void {
  const raw = db.prepare('SELECT hidden_accounts_json FROM chat_navigation_state WHERE singleton=1').pluck().get() as
    string | undefined;
  if (raw === undefined) return;
  let hidden: unknown;
  try {
    hidden = JSON.parse(raw);
  } catch {
    return;
  }
  if (!Array.isArray(hidden) || !hidden.includes(accountId)) return;
  db.prepare('UPDATE chat_navigation_state SET hidden_accounts_json=? WHERE singleton=1').run(
    JSON.stringify(hidden.filter((id) => id !== accountId)),
  );
}
