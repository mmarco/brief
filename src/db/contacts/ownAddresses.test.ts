import { describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { activateGmail } from '../gmail/gmailAccounts';
import { activateGoogleCalendar } from '../google/googleCalendarAccounts';
import { activateImessage } from '../imessage/imessageAccounts';
import { beginSourceOperation, ensureSourceAccount, setSourceEnabled } from '../source/sourceAccounts';
import { gmailRepository } from '../gmail/gmail';
import { removeGmailSourceData } from '../gmail/gmailAccounts';
import { SourceIngestion } from '../../index/sourceIngestion';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { ownAddresses, ownAppleMailAddresses, ownGoogleAddresses } from './ownAddresses';

function ingest(db: Db, accountId: string, keys: string[]): void {
  const op = beginSourceOperation(db, accountId, 'test');
  new SourceIngestion(db, { gmail: gmailRepository }, { limits: { records: 100, bytes: 1_000_000 } }).accept(
    {
      contractVersion: 1,
      source: 'gmail',
      accountId,
      streamId: 'test',
      ingestionOperationId: op.ingestion_operation_id!,
      generation: op.generation,
      batchId: 'b',
      sequence: 0,
      checkpoint: null,
      type: 'batch',
      terminal: true,
      mutations: keys.map((k) => ({ type: 'upsert' as const, payload: fixturePayload(k, 'gmail') })),
    },
    'available',
  );
}

describe('ownGoogleAddresses', () => {
  it('holds connected and kept Google accounts, and drops one being or already deleted', () => {
    const db = open(':memory:');
    try {
      activateGmail(db, 'me@gmail.com', 0);
      activateGoogleCalendar(db, 'cal@example.com');
      const kept = activateGmail(db, 'kept@work.com', 0);
      ingest(db, kept.id, ['k1']);
      setSourceEnabled(db, kept.id, false);
      const emptyDisabled = activateGmail(db, 'empty@example.com', 0);
      setSourceEnabled(db, emptyDisabled.id, false);
      activateImessage(db, 'messages-store:/x/chat.db', 0);
      expect(ownGoogleAddresses(db)).toEqual(['cal@example.com', 'kept@work.com', 'me@gmail.com']);
      db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(kept.id);
      expect(ownGoogleAddresses(db)).not.toContain('kept@work.com');
      db.prepare("UPDATE source_connections SET phase='idle' WHERE account_id=?").run(kept.id);
      removeGmailSourceData(db, kept.id);
      expect(ownGoogleAddresses(db)).toEqual(['cal@example.com', 'me@gmail.com']);
    } finally {
      db.close();
    }
  });
});

describe('ownAddresses with Apple Mail (redesign-contact-page)', () => {
  it("adds each Apple Mail account's own address while it is connected or kept, and drops it while its data is deleted", () => {
    const db = open(':memory:');
    try {
      activateGmail(db, 'me@gmail.com', 0);
      const mail = ensureSourceAccount(db, 'apple-mail', 'store:uuid', 'iCloud');
      setSourceEnabled(db, mail.id, true);
      db.prepare("INSERT INTO apple_mail_stores(epoch,path,device,inode) VALUES('e','/x','1','2')").run();
      db.prepare(
        "INSERT INTO apple_mail_accounts(account_id,epoch,authority,own_address) VALUES(?,'e','UUID','me@own-domain.example')",
      ).run(mail.id);
      expect(ownAppleMailAddresses(db)).toEqual(['me@own-domain.example']);
      expect(ownAddresses(db)).toEqual(['me@gmail.com', 'me@own-domain.example']);
      // Google addresses alone decide work domains.
      expect(ownGoogleAddresses(db)).toEqual(['me@gmail.com']);
      setSourceEnabled(db, mail.id, false);
      expect(ownAppleMailAddresses(db)).toEqual([]);
      db.prepare("UPDATE apple_mail_accounts SET own_address='ME@gmail.com' WHERE account_id=?").run(mail.id);
      setSourceEnabled(db, mail.id, true);
      db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(mail.id);
      expect(ownAppleMailAddresses(db)).toEqual([]);
    } finally {
      db.close();
    }
  });
});
