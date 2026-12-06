/**
 * Read-only access to Apple Mail's Envelope Index.
 *
 *   ~/Library/Mail/V<N>/MailData/Envelope Index
 *           │
 *           ▼ better-sqlite3 (readonly: true)
 *           │
 *      messages JOIN subjects JOIN addresses JOIN summaries JOIN message_global_data
 *           │
 *           ▼  one row = one message envelope
 *           │
 *       listMessages()      latestReceivedAt()
 *
 * Historical reader retained for legacy tests. Normal imports use source-reader.ts.
 * The legacy recipient join/role comments below are superseded by verified V10
 * source-reader behavior: recipients.message joins ROWID; 0=To, 1=Cc.
 *
 * Schema discovered on macOS 26.x via scripts/probe-mail-schema.sh
 * (V10/MailData/Envelope Index). The columns this connector relies on:
 *
 *   messages
 *     ROWID            INTEGER PK
 *     message_id       INTEGER     # FK to message_global_data.message_id (NOT the RFC2822 header)
 *     sender           INTEGER     # FK → addresses.ROWID
 *     subject_prefix   TEXT        # "Re:", "Fwd:" — stored separately from subject
 *     subject          INTEGER     # FK → subjects.ROWID
 *     summary          INTEGER     # FK → summaries.ROWID  (this is the snippet/preview)
 *     date_sent        INTEGER     # unix seconds, UTC
 *     date_received    INTEGER     # unix seconds, UTC
 *     conversation_id  INTEGER     # thread group key
 *     mailbox          INTEGER     # FK → mailboxes.ROWID
 *     deleted          INTEGER     # 1 = trashed, exclude
 *
 *   subjects (ROWID, subject TEXT)
 *   summaries (ROWID, summary TEXT)
 *   addresses (ROWID, address TEXT, comment TEXT)   # comment = display name
 *   message_global_data (ROWID, message_id INTEGER, message_id_header TEXT, ...)
 *      # message_id_header IS the RFC2822 Message-ID header when present.
 *      # Joined via message_global_data.message_id = messages.message_id.
 *   recipients (ROWID, message INTEGER, address INTEGER, type INTEGER, position INTEGER)
 *      # type: 1=To, 2=Cc, 3=Bcc (best-effort; not formally documented by Apple)
 *
 * The brief's "use Message-ID header as the stable id" plan stands — but
 * the header lives in `message_global_data.message_id_header`, joined via
 * the INTEGER message_id, not as a column on `messages`. When the header
 * is null we fall back to `apple-mail:rowid:<rowid>` (machine-scoped but
 * still stable on this Mac).
 *
 * IRON RULE: opened with `readonly: true, fileMustExist: true`. Brief never
 * writes to the user's mail index. WAL sidecars (`Envelope Index-wal`,
 * `Envelope Index-shm`) are read-safe — SQLite's WAL readers don't block
 * Mail.app's writers.
 */

import Database, { type Database as DbType } from 'better-sqlite3';

export interface MailMessageRow {
  /** SQLite ROWID. Used as the machine-local fallback id. */
  rowid: number;
  /** RFC 2822 Message-ID header value, when stored. null otherwise. */
  messageIdHeader: string | null;
  /** Subject line (without the `Re:`/`Fwd:` prefix). May be empty. */
  subject: string;
  /** `"Re: "`, `"Fwd: "`, etc. Empty when no prefix. Always include the trailing space when present. */
  subjectPrefix: string;
  /** Pre-rendered plain-text preview Apple computes for the message list. */
  summary: string;
  /** Sender email address. May be empty if address row is missing. */
  senderAddress: string;
  /** Sender display name (the `comment` column on `addresses`). Empty when absent. */
  senderName: string;
  /** All To/Cc/Bcc recipient email addresses. May be empty. */
  recipientAddresses: string[];
  /** Unix seconds, UTC. 0 when missing. */
  dateSentSec: number;
  /** Unix seconds, UTC. 0 when missing. */
  dateReceivedSec: number;
  /** Thread/conversation grouping key. */
  conversationId: number;
  /**
   * `mailboxes.url` for the folder this message lives in, e.g.
   * `imap://<accountUUID>/INBOX`. Empty when the mailbox row is missing.
   *
   * This is what bounds the `.emlx` directory walk: the URL maps
   * arithmetically to the on-disk `.mbox` directory (see `emlx.ts` §1), so
   * the body index only ever scans folders that actually hold in-window
   * messages instead of the whole store.
   */
  mailboxUrl: string;
}

export type EnvelopeIndexOpener = (path: string) => DbType;

export const defaultEnvelopeIndexOpener: EnvelopeIndexOpener = (path) =>
  new Database(path, { readonly: true, fileMustExist: true });

/**
 * List non-trashed messages in the index. `since` is unix seconds; only
 * messages with `date_received > since` are returned. `limit` caps the
 * row count for cursor pagination. Ordering: `date_received DESC` so the
 * freshest messages come back first (matches Mail.app's default sort).
 *
 * The query joins subjects/summaries/addresses LEFT — a missing row in any
 * of those tables shouldn't drop the message; we substitute empty strings.
 * Recipients are gathered in a second query (one round-trip per batch) to
 * keep the main SELECT simple; SQLite handles the per-message lookup
 * cheaply because `recipients(message)` is indexed implicitly via the FK.
 */
export function listMessages(db: DbType, opts: { since?: number; limit?: number } = {}): MailMessageRow[] {
  const since = opts.since ?? -Infinity;
  const limit = opts.limit ?? 100000;

  // Mailbox-URL filter. Mail.app stores per-account/per-folder mailboxes
  // in the `mailboxes` table; `url` looks like
  // `imap://user@server/INBOX`, `imap://...;INBOX/Junk`, etc. We
  // exclude any folder whose path segment contains "Junk", "Spam", or
  // "Bulk Mail" so spam-sender stubs don't pollute the contact graph.
  // Drafts AND Sent are kept — per-user decision 2026-05-12.
  // The mailbox JOIN is LEFT so a message with NULL mailbox (transient
  // rows during account setup) still flows through.
  const rows = db
    .prepare<
      [number, number],
      {
        rowid: number;
        message_id: number | null;
        subject_prefix: string | null;
        subject_text: string | null;
        summary_text: string | null;
        sender_address: string | null;
        sender_comment: string | null;
        date_sent: number | null;
        date_received: number | null;
        conversation_id: number | null;
        message_id_header: string | null;
        mailbox_url: string | null;
      }
    >(
      `
      SELECT
        m.ROWID                       AS rowid,
        m.message_id                  AS message_id,
        m.subject_prefix              AS subject_prefix,
        s.subject                     AS subject_text,
        sm.summary                    AS summary_text,
        a.address                     AS sender_address,
        a.comment                     AS sender_comment,
        m.date_sent                   AS date_sent,
        m.date_received               AS date_received,
        m.conversation_id             AS conversation_id,
        mgd.message_id_header         AS message_id_header,
        mb.url                        AS mailbox_url
      FROM messages m
      LEFT JOIN subjects  s   ON s.ROWID  = m.subject
      LEFT JOIN summaries sm  ON sm.ROWID = m.summary
      LEFT JOIN addresses a   ON a.ROWID  = m.sender
      LEFT JOIN message_global_data mgd ON mgd.message_id = m.message_id
      LEFT JOIN mailboxes mb ON mb.ROWID = m.mailbox
      WHERE COALESCE(m.deleted, 0) = 0
        AND (
              mb.url IS NULL
           OR (
                  mb.url NOT LIKE '%/Junk%'
              AND mb.url NOT LIKE '%/Spam%'
              AND mb.url NOT LIKE '%/Bulk%25Mail%'
              AND mb.url NOT LIKE '%/Bulk Mail%'
              )
        )
        AND COALESCE(m.date_received, 0) > ?
      ORDER BY m.date_received DESC
      LIMIT ?
      `,
    )
    .all(since === -Infinity ? 0 : since, limit);

  if (rows.length === 0) return [];

  const recipStmt = db.prepare<[number], { address: string | null }>(
    `
    SELECT a.address AS address
    FROM recipients r
    JOIN addresses a ON a.ROWID = r.address
    WHERE r.message = ?
    ORDER BY r.position ASC
    `,
  );

  const out: MailMessageRow[] = [];
  for (const r of rows) {
    if (typeof r.rowid !== 'number') continue;
    // The `message` FK in `recipients` points at messages.message_id (the
    // INTEGER), NOT messages.ROWID. message_id can be null for transient
    // rows; treat null as no recipients.
    const recipients =
      typeof r.message_id === 'number'
        ? recipStmt
            .all(r.message_id)
            .map((x) => x.address ?? '')
            .filter((s) => s.length > 0)
        : [];
    out.push({
      rowid: r.rowid,
      messageIdHeader: r.message_id_header ?? null,
      subject: (r.subject_text ?? '').trim(),
      subjectPrefix: r.subject_prefix ?? '',
      summary: (r.summary_text ?? '').trim(),
      senderAddress: (r.sender_address ?? '').trim(),
      senderName: (r.sender_comment ?? '').trim(),
      recipientAddresses: recipients,
      dateSentSec: r.date_sent ?? 0,
      dateReceivedSec: r.date_received ?? 0,
      conversationId: r.conversation_id ?? 0,
      mailboxUrl: r.mailbox_url ?? '',
    });
  }
  return out;
}

/**
 * Largest `date_received` in the index (unix seconds, UTC). Returns 0 when
 * the store is empty. Used by the watch loop to skip the listMessages call
 * when the index hasn't progressed.
 */
export function latestReceivedAt(db: DbType): number {
  const row = db
    .prepare<[], { v: number | null }>(`SELECT MAX(date_received) AS v FROM messages WHERE COALESCE(deleted, 0) = 0`)
    .get();
  if (!row || row.v === null) return 0;
  return row.v;
}
