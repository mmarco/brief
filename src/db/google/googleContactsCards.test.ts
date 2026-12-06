import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../index';
import { activateGoogleContacts } from './googleContactsAccounts';
import { getSourceConnection, beginSourceOperation, setSourceEnabled } from '../source/sourceAccounts';
import { SourceIngestion } from '../../index/sourceIngestion';
import { googleContactsRepository } from './googleContactsRepository';
import { mapGoogleContact } from '../../connectors/google-contacts/source-mapper';
import { getGoogleSourceCard, googleCardAccounts, listGoogleSourceCards } from './googleContactsCards';

describe('Google card inspection', () => {
  it('pages summaries by account and sees disconnected retained cards, not deleting or foreign IDs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-google-card-reader-'));
    const db = open(join(dir, 'brief.db'));
    try {
      const account = activateGoogleContacts(db, 'one@example.com');
      const operation = beginSourceOperation(db, account.id, 'cards');
      const ingest = new SourceIngestion(
        db,
        { 'google-contacts': googleContactsRepository },
        { limits: { records: 100, bytes: 1000000 } },
      );
      const payloads = ['1', '2'].map((n) =>
        mapGoogleContact(
          {
            resourceName: `people/${n}`,
            names: [{ displayName: `Card ${n}` }],
            emailAddresses: [{ value: `${n}@example.com` }],
            biographies: [{ value: '<p>Hi</p><script>bad()</script>', contentType: 'TEXT_HTML' }],
            metadata: { sources: [{ type: 'CONTACT' }] },
          },
          'US',
        ),
      );
      ingest.accept(
        {
          contractVersion: 1,
          source: 'google-contacts',
          accountId: account.id,
          streamId: 'cards',
          ingestionOperationId: operation.ingestion_operation_id!,
          generation: account.generation,
          batchId: 'page-0',
          sequence: 0,
          checkpoint: { page: null },
          type: 'batch',
          terminal: true,
          mutations: payloads.map((payload) => ({ type: 'upsert' as const, payload })),
        },
        'available',
      );
      const first = listGoogleSourceCards(db, account.id, null, 1);
      expect(first.items).toHaveLength(1);
      expect(first.nextCursor).toBeTruthy();
      expect(listGoogleSourceCards(db, account.id, first.nextCursor, 1).items).toHaveLength(1);
      expect(getGoogleSourceCard(db, account.id, first.items[0]!.id)?.card.fields.emailAddresses).toHaveLength(1);
      expect(getGoogleSourceCard(db, account.id, first.items[0]!.id)?.card.fields.biographies?.[0]?.value).toBe('Hi');
      expect(getGoogleSourceCard(db, 'foreign', first.items[0]!.id)).toBeNull();
      expect(googleCardAccounts(db)).toMatchObject([{ count: 2, accountLabel: 'one@example.com' }]);
      setSourceEnabled(db, account.id, false);
      expect(getSourceConnection(db, account.id).enabled).toBe(0);
      expect(listGoogleSourceCards(db, account.id, null, 10).items).toHaveLength(2);
      db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(account.id);
      expect(listGoogleSourceCards(db, account.id, null, 10).items).toHaveLength(0);
      expect(getGoogleSourceCard(db, account.id, first.items[0]!.id)).toBeNull();
      expect(googleCardAccounts(db)).toHaveLength(0);
      expect(() => listGoogleSourceCards(db, account.id, null, 101)).toThrow('invalid-card-limit');
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
