import { describe, expect, it } from 'vitest';
import { open } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import { seedRecord } from '../rag/testing';
import { applyOutlookFolderTree, outlookFolders, saveOutlookDeltaLink } from './outlookMailFolders';

const tree = [
  { id: 'root-inbox', parentId: null, name: 'Inbox', role: 'inbox' as const },
  { id: 'clients', parentId: 'root-inbox', name: 'Clients', role: null },
  { id: 'trash', parentId: null, name: 'Deleted Items', role: 'deleteditems' as const },
  { id: 'trash-sub', parentId: 'trash', name: 'Old', role: null },
  { id: 'junk', parentId: null, name: 'Junk Email', role: 'junkemail' as const },
];
describe('applyOutlookFolderTree', () => {
  it('holds every folder except excluded roles and their descendants', () => {
    const db = open(':memory:');
    const a = ensureSourceAccount(db, 'outlook-mail', 'k');
    const view = applyOutlookFolderTree(db, a.id, tree);
    expect(Object.fromEntries(view.map((f) => [f.id, f.held]))).toEqual({
      'root-inbox': true,
      clients: true,
      trash: false,
      'trash-sub': false,
      junk: false,
    });
  });
  it('flips held on existing messages when a folder moves under Deleted Items, and back', () => {
    const db = open(':memory:');
    const a = ensureSourceAccount(db, 'outlook-mail', 'k');
    applyOutlookFolderTree(db, a.id, tree);
    const { id } = seedRecord(db, 'outlook-mail', 'held', {
      accountId: a.id,
      folder: { id: 'clients', role: null, name: 'Clients', held: true },
    });
    const held = (): number =>
      (db.prepare('SELECT held FROM outlook_mail_messages WHERE record_id=?').get(id) as { held: number }).held;
    applyOutlookFolderTree(
      db,
      a.id,
      tree.map((f) => (f.id === 'clients' ? { ...f, parentId: 'trash' } : f)),
    );
    expect(held()).toBe(0);
    applyOutlookFolderTree(db, a.id, tree);
    expect(held()).toBe(1);
  });
  it('renames a folder on its messages without a new revision', () => {
    const db = open(':memory:');
    const a = ensureSourceAccount(db, 'outlook-mail', 'k');
    applyOutlookFolderTree(db, a.id, tree);
    const { id } = seedRecord(db, 'outlook-mail', 'held', {
      accountId: a.id,
      folder: { id: 'clients', role: null, name: 'Clients', held: true },
    });
    const revision = (): number =>
      (db.prepare('SELECT revision FROM source_records WHERE id=?').get(id) as { revision: number }).revision;
    const r0 = revision();
    applyOutlookFolderTree(
      db,
      a.id,
      tree.map((f) => (f.id === 'clients' ? { ...f, name: 'Customers' } : f)),
    );
    expect(db.prepare('SELECT folder_name FROM outlook_mail_messages WHERE record_id=?').get(id)).toEqual({
      folder_name: 'Customers',
    });
    expect(revision()).toBe(r0);
  });
  it('keeps a delta link across re-application and forgets it for a folder that disappears', () => {
    const db = open(':memory:');
    const a = ensureSourceAccount(db, 'outlook-mail', 'k');
    applyOutlookFolderTree(db, a.id, tree);
    saveOutlookDeltaLink(db, a.id, 'clients', 'https://graph.microsoft.com/v1.0/x?$deltatoken=1');
    applyOutlookFolderTree(db, a.id, tree);
    expect(outlookFolders(db, a.id).find((f) => f.id === 'clients')?.deltaLink).toContain('deltatoken=1');
    applyOutlookFolderTree(
      db,
      a.id,
      tree.filter((f) => f.id !== 'clients'),
    );
    expect(outlookFolders(db, a.id).find((f) => f.id === 'clients')).toBeUndefined();
  });
  it('never holds a folder however deep under Deleted Items', () => {
    const db = open(':memory:');
    const a = ensureSourceAccount(db, 'outlook-mail', 'k');
    const chain = Array.from({ length: 70 }, (_, i) => ({
      id: `deep-${i}`,
      parentId: i === 0 ? 'trash' : `deep-${i - 1}`,
      name: `Deep ${i}`,
      role: null,
    }));
    const view = applyOutlookFolderTree(db, a.id, [...tree, ...chain]);
    expect(view.find((f) => f.id === 'deep-69')?.held).toBe(false);
    expect(view.filter((f) => f.id.startsWith('deep-')).every((f) => !f.held)).toBe(true);
  });
  it("gives messages stored before any folder row their folder's held flag and name", () => {
    const db = open(':memory:');
    const a = ensureSourceAccount(db, 'outlook-mail', 'k');
    const { id } = seedRecord(db, 'outlook-mail', 'early', {
      accountId: a.id,
      folder: { id: 'trash-sub', role: null, name: 'Stale name', held: true },
    });
    const revision = (): number =>
      (db.prepare('SELECT revision FROM source_records WHERE id=?').get(id) as { revision: number }).revision;
    const r0 = revision();
    applyOutlookFolderTree(db, a.id, tree);
    expect(db.prepare('SELECT held, folder_name FROM outlook_mail_messages WHERE record_id=?').get(id)).toEqual({
      held: 0,
      folder_name: 'Old',
    });
    expect(revision()).toBe(r0);
  });
  it('ignores a parent cycle and treats an orphan as a top-level folder', () => {
    const db = open(':memory:');
    const a = ensureSourceAccount(db, 'outlook-mail', 'k');
    const view = applyOutlookFolderTree(db, a.id, [
      { id: 'x', parentId: 'y', name: 'X', role: null },
      { id: 'y', parentId: 'x', name: 'Y', role: null },
      { id: 'z', parentId: 'missing', name: 'Z', role: null },
    ]);
    expect(view.every((f) => f.held)).toBe(true);
  });
});
