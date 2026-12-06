import { describe, expect, it } from 'vitest';
import { open } from '../index';
import { ensureSourceAccount, hasEnabledOrRetainedSourceAccount, setSourceEnabled } from './sourceAccounts';

// Value: protects=first-run Setup opens only on a profile with no enabled or retained source account (first-run-setup "Upgraded profile"); fails_when=a discovered but never-connected account counts, or a disconnected account whose records are kept does not; why_new=self-contained-mac-install 6.1; seam=the source account tables
describe('hasEnabledOrRetainedSourceAccount', () => {
  it('is false on a new profile and for an account Brief only discovered', () => {
    const db = open(':memory:');
    expect(hasEnabledOrRetainedSourceAccount(db)).toBe(false);
    ensureSourceAccount(db, 'apple-calendar', 'ek-source-1', 'iCloud');
    expect(hasEnabledOrRetainedSourceAccount(db)).toBe(false);
  });

  it('is true for an enabled account, and for a disabled one whose records are kept', () => {
    const db = open(':memory:');
    const account = ensureSourceAccount(db, 'gmail', 'me@example.com');
    setSourceEnabled(db, account.id, true);
    expect(hasEnabledOrRetainedSourceAccount(db)).toBe(true);
    db.prepare(
      "INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state) VALUES('r1',?,'a','gmail',1,'i',1,'p','live')",
    ).run(account.id);
    setSourceEnabled(db, account.id, false);
    expect(hasEnabledOrRetainedSourceAccount(db)).toBe(true);
  });
});
