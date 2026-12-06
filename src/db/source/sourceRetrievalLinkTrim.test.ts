/**
 * The trimming rule at the read boundary (retrieval-link-trimming): the body a
 * consumer sees is trimmed, everything else is byte-identical, and the STORED
 * record still holds the provider's real links.
 */
import { describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount } from './sourceAccounts';
import { putSourceRecord, type SourceRecord } from './sourceRecords';
import { enqueueProjection } from './sourceProjection';
import { stepContactProjection } from '../contacts/contactProjection';
import { getContactForSourceCard, listContactInteractions } from '../contacts/contactRelations';
import { RETRIEVAL_REPOSITORIES, readRetrievalSource, toRetrievalRead } from './sourceRetrieval';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { normalizeContent } from '../../shared/node/contentNormalization';
import type { SourcePayload } from '../../source/contract';

const SAFE_LINKS =
  'https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fapp.example.com%2Fchat%3Fa%3D00000000&data=05%7C02%7Csomeone%40example.test%7C11112222333344445555666677778888%7Caaaaaaaabbbbccccddddeeeeeeeeeeee%7C0%7C0%7C600000000000000000%7CUnknown%7C0%7C%7C%7C&sdata=AAAABBBBCCCCDDDDEEEEFFFFGGGGHHHHIIIIJJJJKKK%3D&reserved=0';
const TRACKING = `https://e.e.mail.realtor.com/c2/1946/${'t'.repeat(600)}`;
const HTML = `<p>See <a href="${TRACKING}">4-7 Sherborn Ct</a> and <a href="${SAFE_LINKS}">Langdock</a>.</p>`;

function mailPayload(key: string): SourcePayload {
  const payload = fixturePayload(key, 'gmail');
  if (payload.source !== 'gmail') throw new Error('fixture');
  payload.body = HTML;
  payload.bodyFormat = 'html';
  payload.title = 'Medford rentals';
  return payload;
}

function insert(db: Db, payload: SourcePayload): SourceRecord {
  const account = ensureSourceAccount(db, payload.source, payload.source);
  const record: SourceRecord = {
    id: `${payload.source}:${payload.nativeKey}`,
    account_id: account.id,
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
    enqueueProjection(db, record, 0);
  })();
  return record;
}

describe('link trimming at the sanitized read boundary', () => {
  it('trims the body and leaves title, preview and body status byte-identical', () => {
    const payload = mailPayload('trim-read');
    const normalized = normalizeContent(payload);
    const record: SourceRecord = {
      id: 'gmail:trim-read',
      account_id: 'one',
      native_key: payload.nativeKey,
      kind: 'gmail',
      revision: 1,
      input_hash: '',
      payload_hash: '',
      normalization_version: 1,
      state: 'live',
    };
    const read = toRetrievalRead(record, { payload, normalized });

    expect(read.body).toContain('4-7 Sherborn Ct (e.e.mail.realtor.com)');
    expect(read.body).toContain('app.example.com/chat');
    expect(read.body).not.toContain('realtor.com/c2');
    expect(read.body).not.toContain('safelinks');
    expect(read.title).toBe(normalized.title);
    expect(read.preview).toBe(normalized.preview);
    expect(read.bodyStatus).toBe(normalized.bodyStatus);
  });

  it('never lets a wrapper leak the recipient or tenant identifiers', () => {
    const payload = mailPayload('trim-leak');
    const record: SourceRecord = {
      id: 'gmail:trim-leak',
      account_id: 'one',
      native_key: payload.nativeKey,
      kind: 'gmail',
      revision: 1,
      input_hash: '',
      payload_hash: '',
      normalization_version: 1,
      state: 'live',
    };
    const read = toRetrievalRead(record, { payload, normalized: normalizeContent(payload) });
    expect(read.body).not.toContain('someone');
    expect(read.body).not.toContain('aaaaaaaabbbb');
    expect(read.body).not.toContain('sdata=');
  });

  it('leaves the stored record holding the original links', () => {
    const db = open(':memory:');
    try {
      const payload = mailPayload('trim-stored');
      const record = insert(db, payload);
      expect(readRetrievalSource(db, record)?.body).not.toContain('realtor.com/c2');

      const stored = RETRIEVAL_REPOSITORIES.gmail.readStored(db, record);
      expect(stored?.normalized.body).toContain(TRACKING);
      expect(stored?.payload.source === 'gmail' ? stored.payload.body : '').toContain(TRACKING);
    } finally {
      db.close();
    }
  });

  it('leaves contact interactions unchanged, because they read title and preview only', async () => {
    const db = open(':memory:');
    try {
      const card = fixturePayload('card', 'apple-contacts');
      if (card.source !== 'apple-contacts') throw new Error('fixture');
      card.identifiers = [
        { kind: 'email', label: 'home', value: 'same@example.test', normalizedValue: 'same@example.test' },
      ];
      const cardRecord = insert(db, card);

      const mail = mailPayload('trim-interaction');
      if (mail.source !== 'gmail') throw new Error('fixture');
      mail.participants = [{ role: 'sender', kind: 'email', value: 'same@example.test' }];
      const mailRecord = insert(db, mail);

      for (let n = 0; n < 30; n++) await stepContactProjection(db, 'US');
      const contactId = getContactForSourceCard(db, cardRecord.id);
      expect(contactId).toBeTruthy();

      const read = readRetrievalSource(db, mailRecord);
      const page = listContactInteractions(db, contactId!, { limit: 10 });
      const row = page.items.find((item) => item.recordId === mailRecord.id);
      expect(row).toBeTruthy();
      expect(row?.preview).toBe(read?.preview);
      expect(row?.title).toBe(read?.title);
    } finally {
      db.close();
    }
  });
});
