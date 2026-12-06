/** Typed Apple Mail reader. The original Envelope Index is always opened read-only. */
import type { Database } from 'better-sqlite3';
import { realpathSync, statSync } from 'node:fs';
import { requireSource, type SourceParticipant } from '../../source/contract';
export interface MailStoreBinding {
  path: string;
  device: string;
  inode: string;
}
export function mailStoreBinding(path: string): MailStoreBinding {
  const canonical = realpathSync(path);
  const stat = statSync(canonical, { bigint: true });
  requireSource(stat.isFile(), 'mail-index-not-file');
  return { path: canonical, device: String(stat.dev), inode: String(stat.ino) };
}
export function assertMailStoreBinding(binding: MailStoreBinding): void {
  const current = mailStoreBinding(binding.path);
  requireSource(current.device === binding.device && current.inode === binding.inode, 'mail-store-reimport-required');
}
/** Preserve source authority exactly. URL hostname parsing would lowercase UUIDs and lose userinfo. */
function parseMailMailboxUrl(url: string): { authority: string; hasMailboxPath: boolean } {
  const match = /^[a-z][a-z0-9+.-]*:\/\/([^/]+)\/(.*)$/i.exec(url);
  requireSource(match, 'mail-account-unavailable');
  let authority: string;
  try {
    authority = decodeURIComponent(match[1]!);
  } catch {
    throw new Error('mail-account-unavailable');
  }
  requireSource(
    authority.length > 0 && !/[\\/\x00-\x20]/.test(authority) && authority !== '.' && authority !== '..',
    'mail-account-unavailable',
  );
  return { authority, hasMailboxPath: match[2]!.length > 0 };
}
/** Message rows must name a concrete mailbox, never an account-root catalog entry. */
export function mailAccountKey(url: string): string {
  const mailbox = parseMailMailboxUrl(url);
  requireSource(mailbox.hasMailboxPath, 'mail-account-unavailable');
  return mailbox.authority;
}
export interface SourceMailRow {
  rowid: number;
  messageId: string | null;
  mailboxUrl: string;
  accountKey: string;
  rfcMessageId: string | null;
  subject: string;
  preview: string;
  sentAt: number | null;
  receivedAt: number | null;
  conversationId: string | null;
  flags: number;
  read: boolean;
  flagged: boolean;
  deleted: boolean;
  participants: SourceParticipant[];
}
interface IndexRow {
  rowid: number;
  message_id: string | null;
  mailbox_url: string | null;
  message_id_header: string | null;
  subject_prefix: string | null;
  subject: string | null;
  summary: string | null;
  date_sent: number | null;
  date_received: number | null;
  conversation_id: string | null;
  flags: number;
  read: number;
  flagged: number;
  deleted: number;
  sender_address: string | null;
  sender_name: string | null;
}
const SELECT = `SELECT m.ROWID rowid,CAST(m.message_id AS TEXT) message_id,mb.url mailbox_url,mgd.message_id_header,
 m.subject_prefix,s.subject,sm.summary,m.date_sent,m.date_received,CAST(nullif(m.conversation_id,0) AS TEXT) conversation_id,
 m.flags,m.read,m.flagged,m.deleted,a.address sender_address,a.comment sender_name
 FROM messages m LEFT JOIN mailboxes mb ON mb.ROWID=m.mailbox
 LEFT JOIN subjects s ON s.ROWID=m.subject LEFT JOIN summaries sm ON sm.ROWID=m.summary
 LEFT JOIN addresses a ON a.ROWID=m.sender
 LEFT JOIN message_global_data mgd ON mgd.message_id=m.message_id`;
const INCLUDED = `coalesce(m.deleted,0)=0 AND coalesce(m.date_received,0)>0 AND m.date_received>? AND (
 mb.url IS NULL OR (mb.url NOT LIKE '%/Junk%' AND mb.url NOT LIKE '%/Spam%'
 AND mb.url NOT LIKE '%/Bulk%25Mail%' AND mb.url NOT LIKE '%/Bulk Mail%'))`;
const date = (seconds: number | null): number | null => (seconds === null || seconds === 0 ? null : seconds * 1000);
export function mailHighWatermark(db: Database): number {
  return (
    db.prepare('SELECT coalesce(max(ROWID),0) n FROM messages').get() as {
      n: number;
    }
  ).n;
}
export function discoverMailAccounts(db: Database): string[] {
  db.prepare(`${SELECT} LIMIT 0`).all();
  db.prepare('SELECT message,address,type,position FROM recipients LIMIT 0').all();
  db.prepare('SELECT message,attachment_id,name FROM attachments LIMIT 0').all();
  return [
    ...new Set(
      (
        db.prepare('SELECT DISTINCT url FROM mailboxes').all() as {
          url: string;
        }[]
      )
        .map((r) => parseMailMailboxUrl(r.url))
        .filter((mailbox) => mailbox.hasMailboxPath)
        .map((mailbox) => mailbox.authority),
    ),
  ];
}
/** Count excluded dates without materializing messages; bound to the walk watermark. */
export function countMailUnknownDates(db: Database, account: string, through: number): number {
  const rows = db
    .prepare(
      `SELECT mb.url,count(*) n FROM messages m JOIN mailboxes mb ON mb.ROWID=m.mailbox
      WHERE m.ROWID<=? AND coalesce(m.deleted,0)=0 AND coalesce(m.date_received,0)<=0
      AND mb.url NOT LIKE '%/Junk%' AND mb.url NOT LIKE '%/Spam%'
      AND mb.url NOT LIKE '%/Bulk%25Mail%' AND mb.url NOT LIKE '%/Bulk Mail%'
      GROUP BY mb.url`,
    )
    .all(through) as Array<{ url: string; n: number }>;
  return rows.reduce((count, row) => count + (mailAccountKey(row.url) === account ? row.n : 0), 0);
}
function hydrate(db: Database, rows: IndexRow[]): SourceMailRow[] {
  if (!rows.length) return [];
  const recipients = db
    .prepare(
      `SELECT r.message,r.type,a.address,a.comment name FROM recipients r
 LEFT JOIN addresses a ON a.ROWID=r.address WHERE r.message IN (${rows.map(() => '?').join(',')})
 ORDER BY r.message,r.type,r.position,r.ROWID`,
    )
    .all(...rows.map((r) => r.rowid)) as {
    message: number;
    type: number | null;
    address: string | null;
    name: string | null;
  }[];
  const grouped = new Map<number, SourceParticipant[]>();
  for (const r of recipients) {
    // Verified against live MIME headers: recipients.message references messages.ROWID;
    // type 0 is To. The old fixture's message_id join and 1-based types were wrong.
    requireSource(r.type === 0 || r.type === 1 || r.type === 2, 'mail-recipient-role-unavailable');
    requireSource(r.address !== null && r.address.length > 0, 'mail-recipient-address-unavailable');
    const role = r.type === 0 ? 'to' : r.type === 1 ? 'cc' : 'bcc';
    const list = grouped.get(r.message) ?? [];
    list.push({ role, kind: 'email', value: r.address, ...(r.name ? { name: r.name } : {}) });
    grouped.set(r.message, list);
  }
  return rows.map((r) => ({
    rowid: r.rowid,
    messageId: r.message_id,
    mailboxUrl: r.mailbox_url ?? '',
    accountKey: mailAccountKey(r.mailbox_url ?? ''),
    rfcMessageId: r.message_id_header,
    subject: ((r.subject_prefix ?? '') + (r.subject ?? '')).trim(),
    preview: r.summary ?? '',
    sentAt: date(r.date_sent),
    receivedAt: date(r.date_received),
    conversationId: r.conversation_id ? String(r.conversation_id) : null,
    flags: r.flags,
    read: !!r.read,
    flagged: !!r.flagged,
    deleted: !!r.deleted,
    participants: [
      ...(r.sender_address
        ? [
            {
              role: 'sender' as const,
              kind: 'email' as const,
              value: r.sender_address,
              ...(r.sender_name ? { name: r.sender_name } : {}),
            },
          ]
        : []),
      ...(grouped.get(r.rowid) ?? []),
    ],
  }));
}
export interface MailPage {
  rows: SourceMailRow[];
  cursor: number;
  done: boolean;
}
/** Scan bounded global pages, then select account: empty account pages still advance the scan. */
export function readMailPage(
  db: Database,
  options: {
    account: string;
    after: number;
    through: number;
    since: number;
    limit: number;
  },
): MailPage {
  requireSource(
    Number.isSafeInteger(options.limit) && options.limit > 0 && options.limit <= 200,
    'invalid-mail-page-limit',
  );
  requireSource(Number.isSafeInteger(options.since), 'invalid-mail-page-bound');
  for (const n of [options.after, options.through])
    requireSource(Number.isSafeInteger(n) && n >= 0, 'invalid-mail-page-bound');
  const raw = db
    .prepare(`${SELECT} WHERE m.ROWID>? AND m.ROWID<=? AND ${INCLUDED} ORDER BY m.ROWID LIMIT ?`)
    .all(options.after, options.through, options.since, options.limit) as IndexRow[];
  const rows = hydrate(
    db,
    raw.filter((r) => mailAccountKey(r.mailbox_url ?? '') === options.account),
  );
  return { rows, cursor: raw.at(-1)?.rowid ?? options.after, done: raw.length < options.limit };
}
export function readExactMail(db: Database, rowid: number): SourceMailRow | null {
  requireSource(Number.isSafeInteger(rowid) && rowid > 0, 'invalid-mail-key');
  return hydrate(db, db.prepare(`${SELECT} WHERE m.ROWID=?`).all(rowid) as IndexRow[])[0] ?? null;
}
/**
 * Highest ROWID Mail ever assigned to a message. V10 `messages` is AUTOINCREMENT, so a key at or
 * below it that is gone was removed and is never reused. Null when the table could reuse keys.
 */
export function mailKeySequence(db: Database): number | null {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sqlite_sequence'").get()) return null;
  const row = db.prepare("SELECT seq FROM sqlite_sequence WHERE name='messages'").get() as { seq: number } | undefined;
  return row && Number.isSafeInteger(row.seq) ? row.seq : null;
}
/** Mailbox URLs of the account's other unflagged rows carrying this Mail message id (a reinserted copy). */
export function mailMessageMailboxes(db: Database, account: string, messageId: string): string[] {
  requireSource(/^-?\d+$/.test(messageId), 'invalid-mail-key');
  return (
    db
      .prepare(
        `SELECT mb.url FROM messages m JOIN mailboxes mb ON mb.ROWID=m.mailbox
        WHERE m.message_id=? AND coalesce(m.deleted,0)=0`,
      )
      .all(BigInt(messageId)) as { url: string }[]
  )
    .map((r) => r.url)
    .filter((url) => mailAccountKey(url) === account);
}
export function mailAccountPresent(db: Database, account: string): boolean {
  return (db.prepare('SELECT url FROM mailboxes').all() as { url: string }[]).some((r) => {
    const mailbox = parseMailMailboxUrl(r.url);
    // A leftover root cannot prove the account still exists for retained-key deletion.
    return mailbox.hasMailboxPath && mailbox.authority === account;
  });
}
