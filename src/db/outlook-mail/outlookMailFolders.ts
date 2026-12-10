/** Outlook folders per account: the held set (D142) and each folder's committed delta link (D143). */
import type { Db } from '../index';
import { stmt } from '../statements';
import {
  OUTLOOK_EXCLUDED_ROLES,
  type OutlookFolderInput,
  type OutlookFolderRole,
  type OutlookFolderView,
} from '../../source/payloads/outlook-mail';

// Defined beside the payload so the connector can name them without importing src/db.
export type { OutlookFolderInput, OutlookFolderView };

/**
 * A folder is held unless it, or any folder above it, has an excluded role. A
 * cycle or a missing parent ends the walk; there is no depth cut-off, since
 * `seen` bounds the walk by the (finite) folder list, so a deep folder under
 * Deleted Items is never held.
 */
function heldMap(folders: readonly OutlookFolderInput[]): Map<string, boolean> {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const held = new Map<string, boolean>();
  for (const folder of folders) {
    let current: OutlookFolderInput | undefined = folder;
    let ok = true;
    const seen = new Set<string>();
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      if (current.role && OUTLOOK_EXCLUDED_ROLES.has(current.role)) {
        ok = false;
        break;
      }
      current = current.parentId === null ? undefined : byId.get(current.parentId);
    }
    held.set(folder.id, ok);
  }
  return held;
}

/**
 * Replace one account's folder tree with Graph's current list. Each listed
 * folder's held flag and name are carried onto its stored messages in place
 * (no new record revision); a folder Graph no longer lists loses its row
 * and delta link.
 */
export function applyOutlookFolderTree(
  db: Db,
  accountId: string,
  folders: readonly OutlookFolderInput[],
): OutlookFolderView[] {
  const held = heldMap(folders);
  db.transaction(() => {
    const before = new Set(
      (
        stmt(db, 'SELECT folder_id FROM outlook_mail_folders WHERE account_id=?').all(accountId) as Array<{
          folder_id: string;
        }>
      ).map((r) => r.folder_id),
    );
    for (const f of folders) {
      const h = held.get(f.id) ? 1 : 0;
      stmt(
        db,
        `INSERT INTO outlook_mail_folders(account_id,folder_id,parent_id,name,role,held) VALUES(?,?,?,?,?,?)
        ON CONFLICT(account_id,folder_id) DO UPDATE SET parent_id=excluded.parent_id,name=excluded.name,role=excluded.role,held=excluded.held`,
      ).run(accountId, f.id, f.parentId, f.name, f.role, h);
      before.delete(f.id);
      // Every listed folder, including one first seen now: its stored messages take its held flag and name.
      stmt(
        db,
        `UPDATE outlook_mail_messages SET held=?,folder_name=? WHERE account_id=? AND folder_id=?
        AND (held<>? OR folder_name<>?)`,
      ).run(h, f.name, accountId, f.id, h, f.name);
    }
    // A folder Graph no longer lists: its link is gone; its messages keep their last folder until delta moves them (absence is not deletion).
    for (const gone of before)
      stmt(db, 'DELETE FROM outlook_mail_folders WHERE account_id=? AND folder_id=?').run(accountId, gone);
  }).immediate();
  return outlookFolders(db, accountId);
}

export function outlookFolders(db: Db, accountId: string): OutlookFolderView[] {
  return (
    stmt(
      db,
      'SELECT folder_id, role, name, held, delta_link FROM outlook_mail_folders WHERE account_id=? ORDER BY rowid',
    ).all(accountId) as Array<{
      folder_id: string;
      role: OutlookFolderRole | null;
      name: string;
      held: number;
      delta_link: string | null;
    }>
  ).map((r) => ({ id: r.folder_id, role: r.role, name: r.name, held: r.held === 1, deltaLink: r.delta_link }));
}

/** Commit one folder's delta link once its walk's pages are committed. */
export function saveOutlookDeltaLink(db: Db, accountId: string, folderId: string, deltaLink: string): void {
  stmt(db, 'UPDATE outlook_mail_folders SET delta_link=? WHERE account_id=? AND folder_id=?').run(
    deltaLink,
    accountId,
    folderId,
  );
}

/**
 * Live messages of one folder received at or after `lower`, by record id after `after`. The Outlook web app path reads
 * them again after a full walk of the folder (add-browser-session-sources 7.3).
 */
export function liveOutlookMessagesInFolder(
  db: Db,
  accountId: string,
  folderId: string,
  lower: number,
  after: string,
  limit: number,
): Array<{ id: string; nativeKey: string }> {
  return stmt(
    db,
    `SELECT m.record_id id, r.native_key nativeKey FROM outlook_mail_messages m
     JOIN source_records r ON r.id = m.record_id
     WHERE m.account_id = ? AND m.folder_id = ? AND r.state = 'live' AND coalesce(m.received_at, 0) >= ?
       AND m.record_id > ?
     ORDER BY m.record_id LIMIT ?`,
  ).all(accountId, folderId, lower, after, limit) as Array<{ id: string; nativeKey: string }>;
}

/** The key and current ids of a live Outlook message (review 14.1, finding 4). */
export interface OutlookHeldIdentity {
  nativeKey: string;
  messageId: string;
  internetMessageId: string | null;
}

const IDENTITY_SQL = `SELECT r.native_key nativeKey, m.message_id messageId, m.internet_message_id internetMessageId
  FROM outlook_mail_messages m JOIN source_records r ON r.id = m.record_id
  WHERE m.account_id = ? AND r.state = 'live'`;

/**
 * The live messages of the account by one of their ids: their record key (`native_key`), their current Outlook id
 * (`message_id`) or their Internet Message-ID. On the Outlook web app path a move gives a message a new id; its record
 * keeps the key that it was first imported under.
 */
export function outlookHeldIdentities(
  db: Db,
  accountId: string,
  by: 'nativeKey' | 'messageId' | 'internetMessageId',
  values: readonly string[],
): OutlookHeldIdentity[] {
  if (values.length === 0) return [];
  const column = by === 'nativeKey' ? 'r.native_key' : by === 'messageId' ? 'm.message_id' : 'm.internet_message_id';
  return stmt(db, `${IDENTITY_SQL} AND ${column} IN (SELECT value FROM json_each(?))`).all(
    accountId,
    JSON.stringify([...new Set(values)]),
  ) as OutlookHeldIdentity[];
}
