import { describe, expect, it } from 'vitest';
import { open } from '../../db/index';
import { ensureSourceAccount, setSourceEnabled } from '../../db/source/sourceAccounts';
import { initializeSourceSyncSchedule, recordSourceSyncOutcome } from '../../db/source/sourceSyncSchedule';
import { setBrowserAccountState } from '../../db/browser/browserAccounts';
import { verificationIdentity, verificationStatusFor, verificationWarnings } from './verificationAccount';

describe('browser verification account', () => {
  it('groups enabled services under one connected identity and fences their generations', () => {
    const db = open(':memory:');
    try {
      const key = 'one@example.test';
      setBrowserAccountState(db, { provider: 'google', accountKey: key }, 'connected', 10);
      const gmail = ensureSourceAccount(db, 'gmail', key);
      const contacts = ensureSourceAccount(db, 'google-contacts', key);
      setSourceEnabled(db, gmail.id, true);
      setSourceEnabled(db, contacts.id, true);
      const first = verificationIdentity(db, 'google', key)!;
      expect(first.generation).toContain(gmail.id);
      expect(first.generation).toContain(contacts.id);
      expect(verificationStatusFor(db, 'gmail', key, gmail.id, () => 'checking')).toBe('checking');
      expect(verificationStatusFor(db, 'google-contacts', key, contacts.id, () => 'verified')).toBe('verified');
      setSourceEnabled(db, contacts.id, false);
      expect(verificationIdentity(db, 'google', key)?.generation).not.toBe(first.generation);
      expect(verificationStatusFor(db, 'google-contacts', key, contacts.id, () => 'verified')).toBeUndefined();
      setBrowserAccountState(db, { provider: 'google', accountKey: key }, 'sign-in-needed', 11);
      expect(verificationIdentity(db, 'google', key)).toBeNull();
    } finally {
      db.close();
    }
  });

  it('leaves warning reconciliation to the runtime queue', () => {
    const db = open(':memory:');
    try {
      const key = 'one@example.test';
      setBrowserAccountState(db, { provider: 'google', accountKey: key }, 'connected', 10);
      const account = ensureSourceAccount(db, 'gmail', key);
      const { generation } = setSourceEnabled(db, account.id, true);
      initializeSourceSyncSchedule(db);
      recordSourceSyncOutcome(db, account.id, generation, {
        state: 'blocked',
        reason: 'reconnect-required',
        errorCode: 'sign-in-needed',
        failedAt: 20,
      });
      expect(verificationWarnings(db, 'google', key)).toHaveLength(1);
      expect(verificationStatusFor(db, 'gmail', key, account.id, () => 'verified')).toBe('verified');
      expect(verificationStatusFor(db, 'gmail', key, account.id, () => 'checking')).toBe('checking');
    } finally {
      db.close();
    }
  });
});
