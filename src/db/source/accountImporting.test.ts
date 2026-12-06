import { describe, expect, it } from 'vitest';

import { open } from '../index';
import { activateGmail, finishGmailImport } from '../gmail/gmailAccounts';
import { activateGoogleContacts } from '../google/googleContactsAccounts';
import { ensureSourceAccount } from './sourceAccounts';
import { accountImporting } from './accountImporting';

describe('accountImporting', () => {
  it('Gmail imports until its walk completes, and a Reimport resets it', () => {
    const db = open(':memory:');
    const account = activateGmail(db, 'a@example.com', 0);
    expect(accountImporting(db, 'gmail', account.id)).toBe(true);
    finishGmailImport(db, account.id);
    expect(accountImporting(db, 'gmail', account.id)).toBe(false);
    activateGmail(db, 'a@example.com', 0);
    expect(accountImporting(db, 'gmail', account.id)).toBe(true);
  });

  it('Google Contacts imports until its first success', () => {
    const db = open(':memory:');
    const account = activateGoogleContacts(db, 'a@example.com');
    expect(accountImporting(db, 'google-contacts', account.id)).toBe(true);
    db.prepare('INSERT INTO google_contacts_account_state(account_id,last_success_at) VALUES(?,?)').run(account.id, 5);
    expect(accountImporting(db, 'google-contacts', account.id)).toBe(false);
  });

  it('an account with no state row yet is importing', () => {
    const db = open(':memory:');
    const whatsapp = ensureSourceAccount(db, 'whatsapp', 'w1');
    const vault = ensureSourceAccount(db, 'obsidian', 'v1');
    const calendar = ensureSourceAccount(db, 'google-calendar', 'c1');
    expect(accountImporting(db, 'whatsapp', whatsapp.id)).toBe(true);
    expect(accountImporting(db, 'obsidian', vault.id)).toBe(true);
    expect(accountImporting(db, 'google-calendar', calendar.id)).toBe(true);
  });
});
