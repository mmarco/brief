/**
 * The user's own Google addresses are self in every source
 * (add-multiple-google-accounts): they never become or join a Contact, and
 * adding or deleting a Google account re-projects the records that mention
 * its address, without a new import.
 */
import { describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount, setSourceEnabled } from '../source/sourceAccounts';
import { putSourceRecord, type SourceRecord } from '../source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from '../source/sourceRetrieval';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { normalizeContent } from '../../shared/node/contentNormalization';
import { enqueueProjection, projectionStatus } from '../source/sourceProjection';
import {
  CONTACT_TARGET,
  settleOwnAddresses,
  stepContactProjection,
  contactProjectionStatus,
} from './contactProjection';
import { activateGmail } from '../gmail/gmailAccounts';
import { activateOutlookMail } from '../outlook-mail/outlookMailAccounts';
import { upsertMicrosoftAccount } from '../microsoft/microsoftAccounts';
import { microsoftAccountKey } from '../../source/accountKeys';
import { ownAddresses, ownAppleMailAddresses, ownMicrosoftAddresses, ownWorkAddresses } from './ownAddresses';
import { mapOutlookMessage } from '../../connectors/outlook-mail/mapper';
import { classifyParticipants } from '../../index/classify-context';
import { mergeContacts, splitContactIdentity } from './contactDecisions';
import type { SourcePayload } from '../../source/contract';

function insert(db: Db, accountId: string, payload: SourcePayload): SourceRecord {
  const record: SourceRecord = {
    id: `${payload.source}:${payload.nativeKey}`,
    account_id: accountId,
    native_key: payload.nativeKey,
    kind: payload.source,
    revision: 1,
    input_hash: '',
    payload_hash: '',
    normalization_version: 1,
    state: 'live',
  };
  db.transaction(() => {
    putSourceRecord(db, record);
    RETRIEVAL_REPOSITORIES[payload.source].write(db, record, { payload, normalized: normalizeContent(payload) });
    enqueueProjection(
      db,
      record,
      (
        db.prepare('SELECT generation FROM source_connections WHERE account_id=?').get(accountId) as {
          generation: number;
        }
      ).generation,
    );
  })();
  return record;
}
async function drain(db: Db): Promise<void> {
  for (let i = 0; i < 40; i++) {
    await stepContactProjection(db, 'US');
    if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) return;
  }
  throw Error('contact projection did not settle');
}
function mail(
  source: 'gmail' | 'apple-mail',
  nativeKey: string,
  participants: Array<{ role: 'sender' | 'to'; value: string; name?: string }>,
): SourcePayload {
  const payload = fixturePayload(nativeKey, source);
  if (payload.source !== 'gmail' && payload.source !== 'apple-mail') throw Error('fixture');
  payload.participants = participants.map((p) => ({
    role: p.role,
    kind: 'email' as const,
    value: p.value,
    ...(p.name ? { name: p.name } : {}),
  }));
  return payload;
}
const identity = (db: Db, value: string) =>
  db
    .prepare("SELECT contact_id FROM contact_identities WHERE identity_kind='email' AND identity_value=?")
    .get(value) as { contact_id: string } | undefined;
const selfParties = (db: Db, value: string) =>
  (
    db
      .prepare('SELECT count(*) n FROM source_participant_identifiers WHERE normalized_value=? AND self=1')
      .get(value) as { n: number }
  ).n;
const revisions = (db: Db) => db.prepare('SELECT id,revision FROM source_records ORDER BY id').all();

describe('own Google addresses in Contacts', () => {
  it("the user's own mailbox is not a Contact, and stays readable on the message as the user", async () => {
    const db = open(':memory:');
    try {
      const me = activateGmail(db, 'me@gmail.com', 0);
      insert(
        db,
        me.id,
        mail('gmail', 'm1', [
          { role: 'sender', value: 'friend@example.test', name: 'Friend Person' },
          { role: 'to', value: 'Me@Gmail.com' },
        ]),
      );
      await drain(db);
      expect(identity(db, 'me@gmail.com')).toBeUndefined();
      expect(identity(db, 'friend@example.test')).toBeDefined();
      expect(selfParties(db, 'me@gmail.com')).toBe(1);
    } finally {
      db.close();
    }
  });

  it('adding a second account retires its Contact without re-importing; deleting it brings the Contact and the earlier split back', async () => {
    const db = open(':memory:');
    try {
      const me = activateGmail(db, 'me@gmail.com', 0);
      insert(
        db,
        me.id,
        mail('gmail', 'm1', [
          { role: 'sender', value: 'me@work.test', name: 'Marco Morgan' },
          { role: 'to', value: 'me@gmail.com' },
        ]),
      );
      insert(
        db,
        me.id,
        mail('gmail', 'm2', [
          { role: 'sender', value: 'person-6@example.invalid', name: 'Marco Morgan' },
          { role: 'to', value: 'me@gmail.com' },
        ]),
      );
      await drain(db);
      // The user joins the two addresses, then says they are different people.
      const joined = mergeContacts(
        db,
        identity(db, 'me@work.test')!.contact_id,
        identity(db, 'person-6@example.invalid')!.contact_id,
        Date.now(),
      );
      expect(identity(db, 'person-6@example.invalid')!.contact_id).toBe(joined);
      splitContactIdentity(db, joined, { kind: 'email', value: 'me@work.test' }, Date.now());
      await drain(db);
      const decisions = db.prepare('SELECT * FROM contact_decisions ORDER BY rowid').all();
      const before = revisions(db);

      const work = activateGmail(db, 'me@work.test', 0);
      await drain(db);
      expect(identity(db, 'me@work.test')).toBeUndefined();
      expect(selfParties(db, 'me@work.test')).toBe(1);
      expect(identity(db, 'person-6@example.invalid')).toBeDefined();
      expect(revisions(db)).toEqual(before);
      expect(db.prepare('SELECT * FROM contact_decisions ORDER BY rowid').all()).toEqual(decisions);

      // No longer held: an ordinary party again, still split from the other address.
      setSourceEnabled(db, work.id, false);
      await drain(db);
      expect(identity(db, 'me@work.test')).toBeDefined();
      expect(identity(db, 'me@work.test')!.contact_id).not.toBe(identity(db, 'person-6@example.invalid')!.contact_id);
      expect(selfParties(db, 'me@work.test')).toBe(0);
    } finally {
      db.close();
    }
  });

  it('an own address in another source is self too', async () => {
    const db = open(':memory:');
    try {
      activateGmail(db, 'me@work.test', 0);
      const mailAccount = ensureSourceAccount(db, 'apple-mail', 'store:local');
      insert(
        db,
        mailAccount.id,
        mail('apple-mail', 'a1', [
          { role: 'sender', value: 'me@work.test' },
          { role: 'to', value: 'client@example.test' },
        ]),
      );
      await drain(db);
      expect(identity(db, 'me@work.test')).toBeUndefined();
      expect(identity(db, 'client@example.test')).toBeDefined();
    } finally {
      db.close();
    }
  });

  it('queues the affected records as pending until the pass settles', async () => {
    const db = open(':memory:');
    try {
      const me = activateGmail(db, 'me@gmail.com', 0);
      insert(db, me.id, mail('gmail', 'm1', [{ role: 'sender', value: 'me@work.test' }]));
      await drain(db);
      activateGmail(db, 'me@work.test', 0);
      expect(settleOwnAddresses(db)).toEqual(['me@work.test']);
      expect(
        (
          db.prepare('SELECT count(*) n FROM source_projection_work WHERE target_id=?').get(CONTACT_TARGET) as {
            n: number;
          }
        ).n,
      ).toBe(1);
      expect(projectionStatus(db, CONTACT_TARGET)).not.toBe('current');
      expect(settleOwnAddresses(db)).toEqual([]);
      await drain(db);
      expect(projectionStatus(db, CONTACT_TARGET)).toBe('current');
    } finally {
      db.close();
    }
  });
});

describe("an Apple Mail account's own address in Contacts (redesign-contact-page)", () => {
  it('once found, is self on Gmail mail without re-importing; once gone, is a Contact again', async () => {
    const db = open(':memory:');
    try {
      const me = activateGmail(db, 'me@gmail.com', 0);
      insert(
        db,
        me.id,
        mail('gmail', 'm1', [
          { role: 'sender', value: 'me@own-domain.example' },
          { role: 'to', value: 'me@gmail.com' },
          { role: 'to', value: 'friend@example.test' },
        ]),
      );
      await drain(db);
      expect(identity(db, 'me@own-domain.example')).toBeDefined();
      const before = revisions(db);
      const account = ensureSourceAccount(db, 'apple-mail', 'store:uuid', 'iCloud');
      setSourceEnabled(db, account.id, true);
      db.prepare("INSERT INTO apple_mail_stores(epoch,path,device,inode) VALUES('e','/x','1','2')").run();
      db.prepare(
        "INSERT INTO apple_mail_accounts(account_id,epoch,authority,own_address) VALUES(?,'e','UUID','me@own-domain.example')",
      ).run(account.id);
      expect(settleOwnAddresses(db)).toEqual(['me@own-domain.example']);
      await drain(db);
      expect(identity(db, 'me@own-domain.example')).toBeUndefined();
      expect(selfParties(db, 'me@own-domain.example')).toBe(1);
      expect(revisions(db)).toEqual(before);
      db.prepare('UPDATE apple_mail_accounts SET own_address=NULL').run();
      await drain(db);
      expect(identity(db, 'me@own-domain.example')).toBeDefined();
      expect(selfParties(db, 'me@own-domain.example')).toBe(0);
    } finally {
      db.close();
    }
  });
});

describe("a Microsoft account's addresses (add-microsoft-outlook-mail)", () => {
  it('are own and work addresses while Outlook Mail holds the account, and not once its data is deleted', () => {
    const db = open(':memory:');
    try {
      const tenantId = '11111111-1111-1111-1111-111111111111';
      const key = microsoftAccountKey(tenantId, 'me@contoso.example');
      upsertMicrosoftAccount(
        db,
        {
          key,
          address: 'me@contoso.example',
          tenantId,
          type: 'work',
          tenantDomain: 'contoso.example',
          homeAccountId: 'home',
        },
        ['Alias@Contoso.example'],
        1,
      );
      expect(ownAddresses(db)).toEqual([]);
      const outlook = activateOutlookMail(db, key, 'me@contoso.example', 0);
      expect(ownAddresses(db)).toEqual(['alias@contoso.example', 'me@contoso.example']);
      expect(ownWorkAddresses(db)).toEqual(['alias@contoso.example', 'me@contoso.example']);
      // A profile before migration 072 has no Microsoft tables to read.
      db.prepare('DELETE FROM schema_migrations WHERE version=72').run();
      expect(ownMicrosoftAddresses(db)).toEqual([]);
      db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(72,0)').run();
      // Disconnected with its data kept: still the user.
      setSourceEnabled(db, outlook.id, false);
      const kept = insert(db, outlook.id, fixturePayload('o1', 'outlook-mail'));
      expect(ownAddresses(db)).toEqual(['alias@contoso.example', 'me@contoso.example']);
      expect(ownWorkAddresses(db)).toEqual(['alias@contoso.example', 'me@contoso.example']);
      db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(kept.id);
      expect(ownAddresses(db)).toEqual([]);
      setSourceEnabled(db, outlook.id, true);
      expect(ownAddresses(db)).toEqual(['alias@contoso.example', 'me@contoso.example']);
      setSourceEnabled(db, outlook.id, false);
      db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(outlook.id);
      expect(ownAddresses(db)).toEqual([]);
      expect(ownWorkAddresses(db)).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe('a Microsoft account added later (add-microsoft-outlook-mail)', () => {
  // Value: protects=contact-consolidation "Adding a Microsoft account" and microsoft-accounts "Work domain from a work account"; fails_when=ownMicrosoftAddresses leaves ownAddresses or ownWorkAddresses, or settleOwnAddresses misses it; why_new=new account kind; seam=the Outlook mapper as the driver calls it
  it('makes its address self on Gmail mail without re-importing, and its domain a work domain for Outlook mail', async () => {
    const db = open(':memory:');
    try {
      const me = activateGmail(db, 'me@gmail.com', 0);
      insert(
        db,
        me.id,
        mail('gmail', 'm1', [
          { role: 'sender', value: 'me@contoso.com', name: 'Marco Morgan' },
          { role: 'to', value: 'me@gmail.com' },
        ]),
      );
      await drain(db);
      expect(identity(db, 'me@contoso.com')).toBeDefined();
      const before = revisions(db);
      // As the Outlook Mail driver classifies: own work addresses and Apple Mail's personal ones, read once per run.
      const ana = (): SourcePayload =>
        mapOutlookMessage(
          {
            id: 'AAMk-ana',
            changeKey: 'ck',
            conversationId: 'conv-ana',
            internetMessageId: null,
            parentFolderId: 'f-inbox',
            subject: 'Roadmap',
            bodyPreview: 'Short',
            body: { contentType: 'text', content: 'The roadmap for next quarter.' },
            receivedDateTime: '2026-10-01T10:00:00Z',
            sentDateTime: '2026-10-01T09:59:00Z',
            isRead: true,
            isDraft: false,
            flag: { flagStatus: 'notFlagged' },
            categories: [],
            webLink: null,
            from: { emailAddress: { name: 'Ana Costa', address: 'ana@contoso.com' } },
            sender: null,
            toRecipients: [{ emailAddress: { name: 'Me', address: 'me@contoso.com' } }],
            ccRecipients: [],
            bccRecipients: [],
            replyTo: [],
            internetMessageHeaders: [],
            hasAttachments: false,
          },
          { id: 'f-inbox', role: 'inbox', name: 'Inbox', held: true },
          [],
          {
            selfEmail: 'me@contoso.com',
            workDomains: [],
            ownAddresses: ownWorkAddresses(db),
            personalAddresses: ownAppleMailAddresses(db),
          },
        );
      // Before the account is held, contoso.com is no own domain where the record's account is unknown (Apple Mail).
      const unknownAccount = (): string =>
        classifyParticipants(['ana@contoso.com'], { account: null, addresses: ownWorkAddresses(db) }, []);
      expect(unknownAccount()).toBe('ambiguous');

      const tenantId = '11111111-1111-1111-1111-111111111111';
      const key = microsoftAccountKey(tenantId, 'me@contoso.com');
      upsertMicrosoftAccount(
        db,
        { key, address: 'me@contoso.com', tenantId, type: 'work', tenantDomain: 'contoso.com', homeAccountId: 'home' },
        [],
        1,
      );
      const outlook = activateOutlookMail(db, key, 'me@contoso.com', 0);
      await drain(db);
      // Self on the Gmail message; its Contact had nothing else and is gone; nothing re-imported.
      expect(identity(db, 'me@contoso.com')).toBeUndefined();
      expect(selfParties(db, 'me@contoso.com')).toBe(1);
      expect(revisions(db)).toEqual(before);

      expect(ownWorkAddresses(db)).toEqual(['me@contoso.com', 'me@gmail.com']);
      expect(unknownAccount()).toBe('work');
      const payload = ana();
      expect(payload.context).toBe('work');
      insert(db, outlook.id, payload);
      await drain(db);
      expect(identity(db, 'ana@contoso.com')).toBeDefined();
      expect(identity(db, 'me@contoso.com')).toBeUndefined();
      expect(selfParties(db, 'me@contoso.com')).toBe(2);
    } finally {
      db.close();
    }
  });
});
