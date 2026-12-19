import { expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import { putSourceRecord, type SourceRecord } from '../source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from '../source/sourceRetrieval';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { normalizeContent } from '../../shared/node/contentNormalization';
import { enqueueProjection, projectionStatus } from '../source/sourceProjection';
import { CONTACT_TARGET, stepContactProjection, contactProjectionStatus } from './contactProjection';
import { contactNameMatches } from './contactNameMatches';
import { recordContactNameMatchDecision } from './contactNameMatchDecision';
import type { SourcePayload } from '../../source/contract';

function insert(db: Db, payload: SourcePayload): string {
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
  return record.id;
}

function card(db: Db, key: string, name: string, email = `${key}@example.test`): string {
  const payload = fixturePayload(key, key.startsWith('g') ? 'google-contacts' : 'apple-contacts');
  if (payload.source !== 'apple-contacts' && payload.source !== 'google-contacts') throw Error('fixture');
  payload.displayName = name;
  payload.identifiers = [{ kind: 'email', label: 'work', value: email, normalizedValue: email }];
  return insert(db, payload);
}

async function drain(db: Db): Promise<void> {
  for (let i = 0; i < 30; i++) {
    await stepContactProjection(db, 'US');
    if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) return;
  }
  throw Error('projection did not settle');
}

it('uses the same groups on a profile and in People when a Contact has multiple names', async () => {
  const db = open(':memory:');
  try {
    card(db, 'a', 'Alice Chen');
    card(db, 'g', 'Alice Chen');
    card(db, 'b', 'Zoe Wang', 'g@example.test');
    const other = card(db, 'c', 'Zoe Wang');
    await drain(db);
    const { contact_id } = db.prepare('SELECT contact_id FROM contact_source_cards WHERE record_id=?').get(other) as {
      contact_id: string;
    };
    const groups = contactNameMatches(db);
    expect(groups).toHaveLength(2);
    expect(contactNameMatches(db, contact_id)).toEqual(
      groups.filter((group) => group.candidates.some((entry) => entry.contactId === contact_id)),
    );
  } finally {
    db.close();
  }
});

it('uses a matching second card even when the first has a different middle name', async () => {
  const db = open(':memory:');
  try {
    card(db, 'a', 'John Michael Smith');
    card(db, 'b', 'John Patrick Smith', 'a@example.test');
    card(db, 'g', 'John Patrick Smith');
    await drain(db);
    expect(contactNameMatches(db)[0]?.candidates).toHaveLength(2);
  } finally {
    db.close();
  }
});

it('reviews reversed and omitted-middle names but excludes unrelated middle names', async () => {
  const db = open(':memory:');
  try {
    card(db, 'a', 'José Michael Silva');
    card(db, 'g', 'Silva José');
    card(db, 'b', 'José Patrick Silva');
    await drain(db);
    const groups = contactNameMatches(db);
    expect(groups).toHaveLength(2);
    expect(groups.every((group) => group.candidates.length === 2)).toBe(true);
    expect(groups[0]?.candidates).toHaveLength(2);
    expect(groups[0]?.candidates.map((candidate) => candidate.reason)).toContain('Middle name omitted');
    expect(groups[0]?.candidates.map((candidate) => candidate.source)).toEqual(
      expect.arrayContaining(['Apple Contacts', 'Google Contacts']),
    );
    const { contactId, revision } = groups[1]!;
    expect(
      recordContactNameMatchDecision(db, { contactId, revision, action: 'dismiss', selected: [] }, Date.now()),
    ).toBe(true);
    expect(contactNameMatches(db)).toEqual([groups[0]]);
  } finally {
    db.close();
  }
});

it('does not propose a split pair and keeps a revision stable after more mail', async () => {
  const db = open(':memory:');
  try {
    const a = card(db, 'a', 'Maria Silva');
    const b = card(db, 'g', 'Silva Maria');
    await drain(db);
    const group = contactNameMatches(db)[0];
    expect(group?.candidates).toHaveLength(2);
    expect(contactNameMatches(db, group?.candidates[1]?.contactId, { withCounts: false })[0]?.revision).toBe(
      group?.revision,
    );
    const mail = fixturePayload('m', 'gmail');
    if (mail.source !== 'gmail') throw Error('fixture');
    mail.participants = [{ role: 'sender', kind: 'email', value: 'a@example.test' }];
    insert(db, mail);
    await drain(db);
    expect(contactNameMatches(db)[0]?.revision).toBe(group?.revision);
    const pair = [a, b].sort();
    db.prepare(
      "INSERT INTO contact_decisions(a_kind,a_value,b_kind,b_value,decision,created_at) VALUES('card',?,'card',?,'split',?)",
    ).run(pair[0], pair[1], Date.now());
    expect(contactNameMatches(db)).toEqual([]);
    card(db, 'c', 'Maria Silva');
    await drain(db);
    const groups = contactNameMatches(db);
    expect(groups).toHaveLength(2);
    for (const group of groups) {
      expect(group.candidates).toHaveLength(2);
      expect(group.candidates.map((candidate) => candidate.identifier)).toContain('c@example.test');
    }
  } finally {
    db.close();
  }
});
