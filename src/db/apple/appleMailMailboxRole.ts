/**
 * Apple Mail Sent and Drafts mailboxes by name (consolidate-inbox-filters, Decision 7, closed lists from task 1.3),
 * and Trash, which only deletion evidence reads (detect-apple-mail-removed-rows).
 */
import type { Db } from '../index';
import { stmt } from '../statements';
import { ROLE_SCHEMES, splitAppleMailboxUrl } from './appleMailMailboxUrl';

export type AppleMailMailboxRole = 'sent' | 'drafts' | 'trash' | null;

const SENT: ReadonlySet<string> = new Set([
  'sent',
  'sent messages',
  'sent items',
  'sent mail',
  'enviados',
  'itens enviados',
  'mensagens enviadas',
  'e-mails enviados',
  'elementos enviados',
  'mensajes enviados',
  'correo enviado',
]);
const DRAFTS: ReadonlySet<string> = new Set(['drafts', 'draft', 'rascunhos', 'rascunho', 'borradores', 'borrador']);
/** Where Mail puts a deleted message (detect-apple-mail-removed-rows); no tab lists it. */
const TRASH: ReadonlySet<string> = new Set([
  'trash',
  'bin',
  'deleted',
  'deleted messages',
  'deleted items',
  'lixo',
  'lixeira',
  'itens excluídos',
  'itens eliminados',
  'papelera',
  'elementos eliminados',
]);
/** One optional container a server puts its role mailboxes under; a deeper user folder is never a role. */
const PREFIXES = ['[gmail]/', '[google mail]/', 'inbox/', 'inbox.'];

/** The role a mailbox URL names: its decoded, lower-cased path compared whole after one optional prefix. */
export function classifyAppleMailMailbox(url: string): AppleMailMailboxRole {
  const split = splitAppleMailboxUrl(url);
  if (!split || !ROLE_SCHEMES.has(split.scheme)) return null;
  let name: string;
  try {
    name = decodeURIComponent(split.path).toLowerCase();
  } catch {
    return null; // a malformed escape names no role
  }
  const prefix = PREFIXES.find((p) => name.startsWith(p));
  if (prefix) name = name.slice(prefix.length);
  return SENT.has(name) ? 'sent' : DRAFTS.has(name) ? 'drafts' : TRASH.has(name) ? 'trash' : null;
}

/**
 * One account's distinct mailbox keys by a skip-scan of (account_id, mailbox_key) (028): one index seek per key,
 * each past the last, so the cost follows the account's few mailboxes, never its messages (a DISTINCT over the
 * account's range read every entry: about 21 ms at 500,000 messages, measured in task 3.6).
 */
const MAILBOXES_SQL = `WITH RECURSIVE mailboxes(key) AS (
    SELECT min(mailbox_key) FROM apple_mail_messages INDEXED BY apple_mail_messages_mailbox WHERE account_id=@account
    UNION ALL
    SELECT (SELECT min(mailbox_key) FROM apple_mail_messages INDEXED BY apple_mail_messages_mailbox
      WHERE account_id=@account AND mailbox_key>mailboxes.key) FROM mailboxes WHERE mailboxes.key IS NOT NULL)
  SELECT key FROM mailboxes WHERE key IS NOT NULL`;

/** The few mailbox keys with `role`, read from each account's distinct keys; a key two accounts share, once. */
export function appleMailRoleMailboxKeys(db: Db, role: 'sent' | 'drafts', accountIds: readonly string[]): string[] {
  const keys = accountIds.flatMap((account) =>
    (stmt(db, MAILBOXES_SQL).all({ account }) as Array<{ key: string }>).map((r) => r.key),
  );
  return [...new Set(keys)].filter((key) => classifyAppleMailMailbox(key) === role);
}
