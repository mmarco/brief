/**
 * Test fixtures: in-memory SQLite databases that mimic the Apple Mail
 * `Envelope Index` schema discovered on macOS 26.x via
 * `scripts/probe-mail-schema.sh`. Only the columns the connector reads
 * are recreated — Apple ships ~50 tables; we need ~6.
 *
 * Used by the unit tests AND by the e2e in-process fixture so the
 * shapes can never drift. If a column changes in the real schema, both
 * places fail the same way and a single edit fixes them.
 */

import Database, { type Database as DbType } from 'better-sqlite3';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface FixtureMessage {
  rowid: number;
  /** RFC 2822 header. null leaves message_global_data row absent. */
  messageIdHeader: string | null;
  subject: string;
  subjectPrefix: string;
  summary: string;
  senderAddress: string;
  senderName: string;
  recipients: string[];
  dateSentSec: number;
  dateReceivedSec: number;
  conversationId: number;
  deleted: number;
  /**
   * Mailbox URL the message lives in. Used by the mailbox-URL filter
   * (Junk/Spam/Bulk Mail are excluded). Default: INBOX.
   */
  mailboxUrl?: string;
}

/** Account/mailbox identifiers used by the `.emlx` store fixture below. */
export const FIXTURE_ACCOUNT_UUID = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
export const FIXTURE_STORE_UUID = '11111111-2222-3333-4444-555555555555';
export const FIXTURE_INBOX_URL = `imap://${FIXTURE_ACCOUNT_UUID}/INBOX`;

/**
 * Wrap an RFC822 message in the `.emlx` container: a space-padded decimal
 * byte count, the message itself, then Apple's plist trailer.
 *
 * The padding is not decorative — Mail.app writes the count into a
 * fixed-width field so it can rewrite it in place, and the real store's
 * first line is literally `"20060     "`. Fixtures reproduce that so the
 * parser is exercised against the shape it actually meets.
 *
 * @param declaredBytesOverride  Write a byte count that disagrees with the
 *   message length, to exercise the recovery paths. Omit for a correct file.
 */
export function buildEmlxFile(rfc822: string, declaredBytesOverride?: number): Buffer {
  const message = Buffer.from(rfc822, 'utf8');
  const declared = declaredBytesOverride ?? message.length;
  const prefix = Buffer.from(`${declared}     \n`, 'ascii');
  const plist = Buffer.from(
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" ' +
      '"http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
      '<plist version="1.0">\n<dict>\n\t<key>flags</key>\n\t<integer>1</integer>\n' +
      '</dict>\n</plist>\n',
    'ascii',
  );
  return Buffer.concat([prefix, message, plist]);
}

export interface FixtureEmlxFile {
  /** `messages.ROWID`. Becomes the filename. */
  rowid: number;
  /** Raw file bytes. Use `buildEmlxFile` unless testing a corrupt file. */
  contents: Buffer;
  /** Write as `<rowid>.partial.emlx` instead of `<rowid>.emlx`. */
  partial?: boolean;
  /**
   * Shard path segments under `Data/`, e.g. `['2','5']` writes to
   * `Data/2/5/Messages/`. Large mailboxes really do shard like this, so the
   * directory walk must not assume a fixed depth. Default: no shard.
   */
  shard?: readonly string[];
}

/**
 * Materialize a minimal Apple Mail on-disk message store under `mailRoot`,
 * laid out exactly as macOS does it:
 *
 *   <mailRoot>/<accountUUID>/<Folder>.mbox/<storeUUID>/Data/[shard/]Messages/<rowid>.emlx
 *
 * The path is built LITERALLY here rather than via `resolveMailboxDir`, so
 * that the resolver is genuinely under test instead of being checked
 * against itself.
 *
 * @param folder  Folder name as it appears on disk — pass the DECODED name
 *   (`Deleted Messages`), since the `.mbox` directory is not percent-encoded
 *   even though the mailbox URL is.
 */
export function writeFixtureEmlxStore(opts: {
  mailRoot: string;
  files: readonly FixtureEmlxFile[];
  accountUuid?: string;
  folder?: string;
  storeUuid?: string;
}): void {
  const account = opts.accountUuid ?? FIXTURE_ACCOUNT_UUID;
  const folder = opts.folder ?? 'INBOX';
  const store = opts.storeUuid ?? FIXTURE_STORE_UUID;
  const dataDir = join(opts.mailRoot, account, `${folder}.mbox`, store, 'Data');
  for (const f of opts.files) {
    const dir = join(dataDir, ...(f.shard ?? []), 'Messages');
    mkdirSync(dir, { recursive: true });
    const name = f.partial === true ? `${f.rowid}.partial.emlx` : `${f.rowid}.emlx`;
    writeFileSync(join(dir, name), f.contents);
  }
  // An Attachments sibling exists in every real mailbox. Creating one keeps
  // the fixture honest about what the walk has to skip.
  mkdirSync(join(dataDir, 'Attachments'), { recursive: true });
}

/**
 * Build an in-memory SQLite db pre-populated with the supplied messages.
 * Caller owns close().
 */
export function buildFixtureEnvelopeIndex(messages: FixtureMessage[]): DbType {
  const db = new Database(':memory:');
  applySchema(db);
  // ROWIDs in the address/subject/summary side tables are auto-assigned
  // per-row. We don't deduplicate addresses here — the real Mail index
  // does, but the connector should tolerate either shape, and one-shot
  // tests are clearer when each insert is independent.
  const insertSubject = db.prepare('INSERT INTO subjects (subject) VALUES (?)');
  const insertSummary = db.prepare('INSERT INTO summaries (summary) VALUES (?)');
  const insertAddress = db.prepare('INSERT INTO addresses (address, comment) VALUES (?, ?)');
  const insertMessage = db.prepare(
    `INSERT INTO messages (
       ROWID, message_id, sender, subject_prefix, subject, summary,
       date_sent, date_received, conversation_id, mailbox, deleted, flags,
       read, flagged, size, is_urgent
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 0)`,
  );
  const insertMgd = db.prepare('INSERT INTO message_global_data (message_id, message_id_header) VALUES (?, ?)');
  const insertRecipient = db.prepare('INSERT INTO recipients (message, address, type, position) VALUES (?, ?, 1, ?)');
  const insertMailbox = db.prepare(
    'INSERT INTO mailboxes (url, total_count, unread_count, deleted_count, unseen_count, unread_count_adjusted_for_duplicates) VALUES (?, 0, 0, 0, 0, 0)',
  );
  // Dedupe mailbox URL → ROWID across fixture messages so the JOIN
  // counts behave correctly (each unique folder gets one mailboxes row).
  const mailboxIds = new Map<string, number>();
  function getMailboxId(url: string): number {
    const existing = mailboxIds.get(url);
    if (existing !== undefined) return existing;
    const id = Number(insertMailbox.run(url).lastInsertRowid);
    mailboxIds.set(url, id);
    return id;
  }

  for (const m of messages) {
    const subjectId = insertSubject.run(m.subject).lastInsertRowid;
    const summaryId = insertSummary.run(m.summary).lastInsertRowid;
    const senderId = insertAddress.run(m.senderAddress, m.senderName).lastInsertRowid;
    const mailboxId = getMailboxId(m.mailboxUrl ?? 'imap://user@example.com/INBOX');
    // Use rowid+seed as message_id (the INTEGER FK to message_global_data),
    // distinct from the SQLite ROWID so the join via message_id is exercised.
    const messageIdInt = m.rowid * 1_000_003;
    insertMessage.run(
      m.rowid,
      messageIdInt,
      senderId,
      m.subjectPrefix,
      subjectId,
      summaryId,
      m.dateSentSec,
      m.dateReceivedSec,
      m.conversationId,
      mailboxId,
      m.deleted,
    );
    if (m.messageIdHeader !== null) {
      insertMgd.run(messageIdInt, m.messageIdHeader);
    }
    m.recipients.forEach((addr, idx) => {
      const aId = insertAddress.run(addr, '').lastInsertRowid;
      insertRecipient.run(messageIdInt, aId, idx);
    });
  }

  return db;
}

function applySchema(db: DbType): void {
  // V10 messages is AUTOINCREMENT: Mail never reuses a removed message's ROWID.
  db.exec(`
    CREATE TABLE messages (
      ROWID INTEGER PRIMARY KEY AUTOINCREMENT,
      message_id INTEGER,
      sender INTEGER,
      subject_prefix TEXT,
      subject INTEGER,
      summary INTEGER,
      date_sent INTEGER,
      date_received INTEGER,
      conversation_id INTEGER,
      mailbox INTEGER,
      deleted INTEGER,
      flags INTEGER,
      read INTEGER,
      flagged INTEGER,
      size INTEGER,
      is_urgent INTEGER
    );
    CREATE TABLE subjects (ROWID INTEGER PRIMARY KEY, subject TEXT NOT NULL);
    CREATE TABLE summaries (ROWID INTEGER PRIMARY KEY, summary TEXT NOT NULL);
    CREATE TABLE addresses (ROWID INTEGER PRIMARY KEY, address TEXT NOT NULL, comment TEXT NOT NULL);
    CREATE TABLE message_global_data (
      ROWID INTEGER PRIMARY KEY,
      message_id INTEGER,
      message_id_header TEXT
    );
    CREATE TABLE recipients (
      ROWID INTEGER PRIMARY KEY,
      message INTEGER,
      address INTEGER,
      type INTEGER,
      position INTEGER
    );
    CREATE TABLE mailboxes (
      ROWID INTEGER PRIMARY KEY,
      url TEXT NOT NULL,
      total_count INTEGER NOT NULL DEFAULT 0,
      unread_count INTEGER NOT NULL DEFAULT 0,
      deleted_count INTEGER NOT NULL DEFAULT 0,
      unseen_count INTEGER NOT NULL DEFAULT 0,
      unread_count_adjusted_for_duplicates INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX recipients_message_idx ON recipients(message);
    CREATE INDEX mgd_message_id_idx ON message_global_data(message_id);
  `);
}

// ── The macOS Accounts database (accounts-db.ts) ─────────────────────────────

/** A property-list UID, as NSKeyedArchiver references its objects. */
class FixtureUid {
  constructor(readonly value: number) {}
}
type FixturePlist = string | number | boolean | FixtureUid | FixturePlist[] | { [key: string]: FixturePlist };

/** Encodes a small value tree as a `bplist00` document (1-byte refs, fewer than 256 objects). */
function encodeBinaryPlist(root: FixturePlist): Buffer {
  const objects: Buffer[] = [];
  const length = (marker: number, n: number): Buffer =>
    n < 15
      ? Buffer.from([marker | n])
      : n < 256
        ? Buffer.from([marker | 0x0f, 0x10, n])
        : Buffer.from([marker | 0x0f, 0x11, n >> 8, n & 0xff]);
  const add = (value: FixturePlist): number => {
    const index = objects.length;
    objects.push(Buffer.alloc(0));
    let bytes: Buffer;
    if (typeof value === 'string') {
      bytes = /^[\x00-\x7f]*$/.test(value)
        ? Buffer.concat([length(0x50, value.length), Buffer.from(value, 'latin1')])
        : Buffer.concat([length(0x60, value.length), Buffer.from(value, 'utf16le').swap16()]);
    } else if (typeof value === 'boolean') bytes = Buffer.from([value ? 0x09 : 0x08]);
    else if (typeof value === 'number') {
      bytes = Buffer.alloc(5);
      bytes[0] = 0x12;
      bytes.writeUInt32BE(value, 1);
    } else if (value instanceof FixtureUid) bytes = Buffer.from([0x80, value.value]);
    else if (Array.isArray(value)) {
      const refs = value.map(add);
      bytes = Buffer.concat([length(0xa0, refs.length), Buffer.from(refs)]);
    } else {
      const keys = Object.keys(value),
        keyRefs = keys.map(add),
        valueRefs = keys.map((k) => add(value[k]!));
      bytes = Buffer.concat([length(0xd0, keys.length), Buffer.from([...keyRefs, ...valueRefs])]);
    }
    objects[index] = bytes;
    return index;
  };
  add(root);
  if (objects.length > 255) throw new Error('fixture plist too large');
  const header = Buffer.from('bplist00', 'latin1');
  const offsets: number[] = [];
  let at = header.length;
  for (const object of objects) {
    offsets.push(at);
    at += object.length;
  }
  const table = Buffer.alloc(offsets.length * 2);
  offsets.forEach((offset, i) => table.writeUInt16BE(offset, i * 2));
  const trailer = Buffer.alloc(32);
  trailer[6] = 2;
  trailer[7] = 1;
  trailer.writeBigUInt64BE(BigInt(objects.length), 8);
  trailer.writeBigUInt64BE(0n, 16);
  trailer.writeBigUInt64BE(BigInt(at), 24);
  return Buffer.concat([header, ...objects, table, trailer]);
}

/** An NSKeyedArchiver archive of a string, or of an NSArray of strings, as the Accounts database stores property values. */
export function fixtureKeyedArchive(value: string | string[]): Buffer {
  const objects: FixturePlist[] = ['$null'];
  if (typeof value === 'string') objects.push(value);
  else {
    const array: { [key: string]: FixturePlist } = { 'NS.objects': [] };
    objects.push(array);
    for (const item of value) {
      objects.push(item);
      (array['NS.objects'] as FixturePlist[]).push(new FixtureUid(objects.length - 1));
    }
    objects.push({ $classname: 'NSArray', $classes: ['NSArray', 'NSObject'] });
    array.$class = new FixtureUid(objects.length - 1);
  }
  return encodeBinaryPlist({
    $version: 100000,
    $archiver: 'NSKeyedArchiver',
    $top: { root: new FixtureUid(1) },
    $objects: objects,
  });
}

export interface FixtureMailAccount {
  uuid: string;
  username?: string | null;
  /** The account's own IdentityEmailAddress property. */
  identity?: string | string[];
  /** An outgoing (SMTP) account named by SendingAccountIdentifier, with its IdentityEmailAddress. */
  smtp?: { uuid: string; identity: string | string[] };
}

/**
 * A macOS Accounts database with the columns Brief reads, plus a credential
 * table and an unrelated property holding a secret, which must never be read.
 */
export function writeFixtureAccountsDb(path: string, accounts: readonly FixtureMailAccount[]): void {
  const db = new Database(path);
  try {
    db.exec(`CREATE TABLE ZACCOUNT (Z_PK INTEGER PRIMARY KEY, ZIDENTIFIER VARCHAR, ZUSERNAME VARCHAR, ZPARENTACCOUNT INTEGER, ZACCOUNTDESCRIPTION VARCHAR);
      CREATE TABLE ZACCOUNTPROPERTY (Z_PK INTEGER PRIMARY KEY, ZOWNER INTEGER, ZKEY VARCHAR, ZVALUE BLOB);
      CREATE TABLE ZCREDENTIALITEM (Z_PK INTEGER PRIMARY KEY, ZACCOUNTIDENTIFIER VARCHAR, ZPERSISTENTREF BLOB);`);
    const account = db.prepare('INSERT INTO ZACCOUNT(ZIDENTIFIER,ZUSERNAME,ZACCOUNTDESCRIPTION) VALUES(?,?,?)');
    const property = db.prepare('INSERT INTO ZACCOUNTPROPERTY(ZOWNER,ZKEY,ZVALUE) VALUES(?,?,?)');
    for (const a of accounts) {
      const pk = Number(account.run(a.uuid, a.username ?? null, 'Fixture Mail').lastInsertRowid);
      if (a.identity) property.run(pk, 'IdentityEmailAddress', fixtureKeyedArchive(a.identity));
      property.run(pk, 'AuthenticationScheme', fixtureKeyedArchive('fixture-secret-token'));
      if (a.smtp) {
        property.run(pk, 'SendingAccountIdentifier', fixtureKeyedArchive(a.smtp.uuid));
        const smtp = Number(account.run(a.smtp.uuid, null, 'Fixture SMTP').lastInsertRowid);
        property.run(smtp, 'IdentityEmailAddress', fixtureKeyedArchive(a.smtp.identity));
      }
      db.prepare('INSERT INTO ZCREDENTIALITEM(ZACCOUNTIDENTIFIER,ZPERSISTENTREF) VALUES(?,?)').run(
        a.uuid,
        Buffer.from('fixture-credential'),
      );
    }
  } finally {
    db.close();
  }
}

/** The fixture's iCloud-style account: no user name, its address on its outgoing-mail account. */
export const FIXTURE_ACCOUNT_ADDRESS = 'fixture-user@icloud.example';
