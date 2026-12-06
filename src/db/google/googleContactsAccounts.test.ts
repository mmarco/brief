import { describe, expect, it } from 'vitest';
import { open } from '../index';
import { ensureSourceAccount, getSourceConnection } from '../source/sourceAccounts';
import { activateGoogleContacts, disableGoogleContacts, enabledGoogleContactsAccounts } from './googleContactsAccounts';

describe('Google Contacts explicit account activation', () => {
  it('does not enable stored rows or Gmail; keeps verified accounts side by side without merging', () => {
    const db = open(':memory:');
    try {
      const old = ensureSourceAccount(db, 'google-contacts', 'old@example.com');
      ensureSourceAccount(db, 'gmail', 'old@example.com');
      expect(enabledGoogleContactsAccounts(db)).toEqual([]);
      const a = activateGoogleContacts(db, ' Old@Example.COM ');
      expect(a.id).toBe(old.id);
      expect(getSourceConnection(db, a.id).enabled).toBe(1);
      const b = activateGoogleContacts(db, 'new@example.com');
      expect(b.id).not.toBe(a.id);
      // Each Google account runs beside the others (add-multiple-google-accounts).
      expect(getSourceConnection(db, a.id).enabled).toBe(1);
      expect(enabledGoogleContactsAccounts(db)).toHaveLength(2);
      disableGoogleContacts(db, 'old@example.com');
      expect(getSourceConnection(db, a.id).enabled).toBe(0);
      expect(getSourceConnection(db, b.id).enabled).toBe(1);
      disableGoogleContacts(db);
      expect(getSourceConnection(db, b.id).enabled).toBe(0);
      db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(b.id);
      expect(() => activateGoogleContacts(db, 'new@example.com')).toThrow('google-contacts-cleanup-pending');
    } finally {
      db.close();
    }
  });
});
