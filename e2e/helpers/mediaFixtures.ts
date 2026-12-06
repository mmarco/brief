/** TEST ONLY: replace a copy acquired through each source's existing fixture. */
import Database from 'better-sqlite3';
import { readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
export const mediaSources = ['gmail', 'apple-mail', 'imessage', 'whatsapp'] as const;
export type FixtureMediaSource = (typeof mediaSources)[number] | 'slack' | 'outlook-mail';
export interface FixtureMediaRecord {
  id: string;
  account: string;
  attachment: string;
  path: string;
}
/** Keep media-specific reader tests on an eligible received fixture row. */
export function ensureInboxMediaRecord(profile: string, source: FixtureMediaSource, id: string): void {
  const db = new Database(join(profile, 'brief.db'));
  try {
    if (source === 'gmail') {
      db.prepare("DELETE FROM gmail_message_labels WHERE record_id=? AND label='DRAFT'").run(id);
      db.prepare("INSERT OR IGNORE INTO gmail_message_labels(record_id,label) VALUES(?,'INBOX')").run(id);
    } else if (source === 'apple-mail')
      db.prepare("UPDATE apple_mail_messages SET mailbox_key='imap://fixture/INBOX' WHERE record_id=?").run(id);
    else if (source === 'imessage')
      db.prepare("UPDATE imessage_messages SET direction='incoming' WHERE record_id=?").run(id);
    else if (source === 'whatsapp')
      db.prepare("UPDATE whatsapp_messages SET direction='incoming' WHERE record_id=?").run(id);
    else if (source === 'slack') db.prepare("UPDATE slack_messages SET direction='incoming' WHERE record_id=?").run(id);
    else throw Error('No Inbox membership edit for ' + source);
  } finally {
    db.close();
  }
}
export function acquiredMediaRecord(profile: string, source: FixtureMediaSource): FixtureMediaRecord {
  const db = new Database(join(profile, 'brief.db'), { readonly: true });
  try {
    const prefix = source.replace('-', '_'),
      table = source === 'imessage' ? 'imessage_attachment_copies' : `${prefix}_attachment_downloads`;
    const row = db
      .prepare(
        `SELECT a.id attachment,a.record_id id,d.account_id account,d.relative_path path FROM ${prefix}_attachments a JOIN ${table} d ON d.attachment_id=a.id WHERE d.state IN ('downloaded','copied') ${source === 'gmail' || source === 'apple-mail' ? 'AND a.body_format IS NULL' : ''} ${source === 'outlook-mail' ? "AND a.kind='file'" : ''} LIMIT 1`,
      )
      .get() as FixtureMediaRecord | undefined;
    if (!row) throw Error('Fixture has no acquired media: ' + source);
    return row;
  } finally {
    db.close();
  }
}
export function publishMediaFixture(
  profile: string,
  source: FixtureMediaSource,
  record: FixtureMediaRecord,
  name: string,
  mime: string,
  syntheticBytes?: Buffer,
): void {
  const owned = realpathSync(profile),
    within = (root: string): boolean => {
      const path = relative(realpathSync(root), owned);
      return path !== '' && !path.startsWith('..') && !isAbsolute(path);
    };
  if (![tmpdir(), '/tmp'].some(within)) throw Error('Only owned temporary fixture profiles are permitted');
  const bytes = syntheticBytes ?? readFileSync(resolve('src/connectors/testing/media', name)),
    db = new Database(join(profile, 'brief.db'));
  try {
    const prefix = source.replace('-', '_'),
      table = source === 'imessage' ? 'imessage_attachment_copies' : `${prefix}_attachment_downloads`;
    writeFileSync(join(profile, 'source-files', source, record.path), bytes);
    db.prepare(
      `UPDATE ${prefix}_attachments SET ${source === 'slack' ? 'name' : 'filename'}=?,mime_type=? WHERE id=? AND record_id=?`,
    ).run(name.split('/').at(-1), mime, record.attachment, record.id);
    if (source === 'imessage')
      db.prepare('UPDATE imessage_attachments SET transfer_name=?,uti=NULL WHERE id=?').run(
        name.split('/').at(-1),
        record.attachment,
      );
    db.prepare(`UPDATE ${table} SET byte_count=?,digest=? WHERE attachment_id=?`).run(
      bytes.length,
      createHash('sha256').update(bytes).digest('hex'),
      record.attachment,
    );
    db.prepare('UPDATE source_records SET revision=revision+1 WHERE id=?').run(record.id);
  } finally {
    db.close();
  }
}
