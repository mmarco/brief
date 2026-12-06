/** The Contact page's explanation (canonical-contact-dedup). */
import { expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import { putSourceRecord, type SourceRecord } from '../source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from '../source/sourceRetrieval';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { normalizeContent } from '../../shared/node/contentNormalization';
import { enqueueProjection, projectionStatus } from '../source/sourceProjection';
import { CONTACT_TARGET, stepContactProjection, contactProjectionStatus } from './contactProjection';
import { getContactComposition } from './contactComposition';
import { contactOrganization } from './contactCardFields';
import { getContact } from './contacts';
import { mergeContacts, splitContactIdentity, undoContactDecision } from './contactDecisions';
import { setContactKind } from './contactEntityKind';
import { runContactClustering } from './contactClustering';
import type { SourcePayload } from '../../source/contract';

function insert(db: Db, payload: SourcePayload, revision = 1): SourceRecord {
  const account = ensureSourceAccount(db, payload.source, payload.source);
  const record: SourceRecord = {
    id: `${payload.source}:${payload.nativeKey}`,
    account_id: account.id,
    native_key: payload.nativeKey,
    kind: payload.source,
    revision,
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
async function drain(db: Db): Promise<void> {
  for (let i = 0; i < 40; i++) {
    await stepContactProjection(db, 'US');
    if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) return;
  }
  throw Error('contact projection did not settle');
}

it('reports every identity, the rule that attached it and where it came from', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const card = fixturePayload('bob', 'apple-contacts');
    if (card.source !== 'apple-contacts') throw Error('fixture');
    card.displayName = 'Bob Smith';
    card.identifiers = [{ kind: 'email', label: 'work', value: 'bob@work.test', normalizedValue: 'bob@work.test' }];
    const record = insert(db, card);
    const mail = fixturePayload('m', 'gmail');
    if (mail.source !== 'gmail') throw Error('fixture');
    mail.participants = [{ role: 'sender', kind: 'email', value: 'bob@work.test', name: 'Bob Smith' }];
    insert(db, mail);
    await drain(db);

    const contactId = (
      db.prepare("SELECT contact_id FROM contact_identities WHERE identity_value='bob@work.test'").get() as {
        contact_id: string;
      }
    ).contact_id;
    const composition = getContactComposition(db, contactId)!;
    expect(composition.kind).toBe('person');
    expect(composition.identities.map((i) => [i.kind, i.attachedRule])).toEqual([
      ['card', 'root'],
      ['email', 'same-card'],
    ]);
    const address = composition.identities.find((i) => i.kind === 'email')!;
    expect(address.attachedTo).toEqual({ kind: 'card', value: record.id });
    expect(address.label).toBe('Bob Smith');
    expect(address.sources.sort()).toEqual(['apple-contacts', 'gmail']);
    expect(address.records).toBe(1);
    expect(composition.decisions).toEqual([]);
    // Where each identity appears, per source account: the records it takes part in, and the card that lists it.
    const mailAccount = (db.prepare("SELECT id FROM source_accounts WHERE source='gmail'").get() as { id: string }).id;
    expect(address.seenIn).toEqual(
      expect.arrayContaining([
        { source: 'gmail', accountId: mailAccount, account: expect.any(String), records: 1, cardRecordId: null },
        {
          source: 'apple-contacts',
          accountId: record.account_id,
          account: expect.any(String),
          records: 0,
          cardRecordId: record.id,
        },
      ]),
    );
    expect(address.seenIn).toHaveLength(2);
    expect(composition.identities.find((i) => i.kind === 'card')!.seenIn).toEqual([
      {
        source: 'apple-contacts',
        accountId: record.account_id,
        account: expect.any(String),
        records: 0,
        cardRecordId: record.id,
      },
    ]);
    expect(composition.cards[0]).toMatchObject({
      accountId: record.account_id,
      identifiers: [{ kind: 'email', value: 'bob@work.test', label: 'work' }],
    });
  } finally {
    db.close();
  }
});

it("never brings another Contact's card onto a page through a shared number", async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const sam = fixturePayload('sam', 'apple-contacts');
    if (sam.source !== 'apple-contacts') throw Error('fixture');
    sam.displayName = 'Sam Park';
    sam.identifiers = [{ kind: 'phone', label: 'home', value: '+16175550100', normalizedValue: '+16175550100' }];
    const jo = fixturePayload('jo', 'apple-contacts');
    if (jo.source !== 'apple-contacts') throw Error('fixture');
    jo.displayName = 'Jo Park';
    jo.identifiers = [{ kind: 'phone', label: 'home', value: '+16175550100', normalizedValue: '+16175550100' }];
    const samCard = insert(db, sam);
    insert(db, jo);
    await drain(db);
    const samId = (
      db
        .prepare('SELECT contact_id FROM contact_identity_holders WHERE identity_kind=? AND identity_value=?')
        .get('card', samCard.id) as { contact_id: string }
    ).contact_id;
    const phone = getContactComposition(db, samId)!.identities.find((i) => i.kind === 'phone')!;
    expect(phone.shared).not.toBeNull();
    // The landline is on both cards, but Sam's page shows only Sam's.
    expect(phone.seenIn.map((s) => s.cardRecordId)).toEqual([samCard.id]);
  } finally {
    db.close();
  }
});

it('reports a user merge as the user’s decision, and titles a nameless identity by its address', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const one = fixturePayload('m1', 'gmail');
    if (one.source !== 'gmail') throw Error('fixture');
    one.participants = [{ role: 'sender', kind: 'email', value: 'anon@example.test' }];
    insert(db, one);
    const two = fixturePayload('m2', 'gmail');
    if (two.source !== 'gmail') throw Error('fixture');
    two.participants = [{ role: 'sender', kind: 'email', value: 'named@example.test', name: 'Ana Silva' }];
    insert(db, two);
    await drain(db);
    const left = (
      db.prepare("SELECT contact_id FROM contact_identities WHERE identity_value='anon@example.test'").get() as {
        contact_id: string;
      }
    ).contact_id;
    const right = (
      db.prepare("SELECT contact_id FROM contact_identities WHERE identity_value='named@example.test'").get() as {
        contact_id: string;
      }
    ).contact_id;
    const survivor = mergeContacts(db, left, right, Date.now());

    const composition = getContactComposition(db, survivor)!;
    expect(composition.identities.map((i) => i.attachedRule).sort()).toEqual(['root', 'user-merge']);
    expect(composition.identities.find((i) => i.value === 'anon@example.test')!.label).toBe('anon@example.test');
    expect(composition.decisions.map((d) => d.decision)).toEqual(['merge']);
  } finally {
    db.close();
  }
});

it('answers each user action with the composition the Contact page renders', async () => {
  // The IPC handlers are thin wrappers over exactly this sequence: apply the
  // decision, then read the composition back for the reply.
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const one = fixturePayload('m1', 'gmail');
    if (one.source !== 'gmail') throw Error('fixture');
    one.participants = [{ role: 'sender', kind: 'email', value: 'bob@work.test', name: 'Bob Smith' }];
    insert(db, one);
    const two = fixturePayload('m2', 'gmail');
    if (two.source !== 'gmail') throw Error('fixture');
    two.participants = [{ role: 'sender', kind: 'email', value: 'bob@home.test', name: 'Bob Smith' }];
    insert(db, two);
    await drain(db);
    const work = (
      db.prepare("SELECT contact_id FROM contact_identities WHERE identity_value='bob@work.test'").get() as {
        contact_id: string;
      }
    ).contact_id;
    const home = (
      db.prepare("SELECT contact_id FROM contact_identities WHERE identity_value='bob@home.test'").get() as {
        contact_id: string;
      }
    ).contact_id;
    const merged = mergeContacts(db, work, home, Date.now());
    expect(getContactComposition(db, merged)!.identities).toHaveLength(2);

    const moved = splitContactIdentity(db, merged, { kind: 'email', value: 'bob@home.test' }, Date.now());
    expect(moved).not.toBe(merged);
    expect(getContactComposition(db, moved)!.identities.map((i) => i.value)).toEqual(['bob@home.test']);
    expect(getContactComposition(db, merged)!.decisions.map((d) => d.decision)).toEqual(['split']);

    setContactKind(db, moved, 'service', Date.now());
    runContactClustering(db, Date.now());
    expect(getContactComposition(db, moved)!.kind).toBe('service');

    const decision = getContactComposition(db, merged)!.decisions[0]!;
    undoContactDecision(db, decision, Date.now());
    // Undo removes the split, but a service is never merged in by name, so the
    // kind the user set still keeps them apart.
    expect(getContactComposition(db, merged)!.identities).toHaveLength(1);

    setContactKind(db, moved, 'person', Date.now());
    runContactClustering(db, Date.now());
    // Observed names do not reunite independent addresses after the split is undone.
    expect(getContactComposition(db, merged)!.identities).toHaveLength(1);
    mergeContacts(db, merged, moved, Date.now());
    expect(getContactComposition(db, merged)!.identities).toHaveLength(2);
  } finally {
    db.close();
  }
});

it('lists every populated card field and hides the empty ones', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const card = fixturePayload('rich', 'apple-contacts');
    if (card.source !== 'apple-contacts') throw Error('fixture');
    // The shape mirrors a real card that prompted this reader — a leading dot in
    // the name, and a street stuffed into the nickname field — with invented values.
    card.displayName = '.Dorrigan';
    card.identifiers = [
      { kind: 'phone', label: 'mobile', value: '(555) 271-0136', normalizedValue: '+15552710136' },
      { kind: 'phone', label: 'work', value: '1 (555) 815-0198', normalizedValue: '+15558150198' },
    ];
    card.fields = {
      ...card.fields,
      givenName: '.Dorrigan',
      nickname: 'Maple St - Fixtureton',
      postalAddresses: ['Maple St\nFixtureton'],
      urls: ['https://example.test'],
      relations: [{ label: 'sister', name: 'Maria' }],
      dates: [{ label: 'anniversary', date: '2020-01-02' }],
      socialProfiles: [{ label: null, service: 'LinkedIn', username: 'ademarr', url: 'https://linkedin.test/ademarr' }],
    };
    const record = insert(db, card);
    await drain(db);
    const contactId = (
      db.prepare('SELECT contact_id FROM contact_source_cards WHERE record_id=?').get(record.id) as {
        contact_id: string;
      }
    ).contact_id;

    const cards = getContactComposition(db, contactId)!.cards;
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ recordId: record.id, source: 'apple-contacts', name: '.Dorrigan' });
    expect(cards[0]!.fields).toEqual([
      { label: 'Phone (mobile)', value: '(555) 271-0136 · +15552710136' },
      { label: 'Phone (work)', value: '1 (555) 815-0198 · +15558150198' },
      { label: 'First name', value: '.Dorrigan' },
      { label: 'Nickname', value: 'Maple St - Fixtureton' },
      { label: 'Address', value: 'Maple St\nFixtureton' },
      { label: 'URL', value: 'https://example.test' },
      { label: 'Social (LinkedIn)', value: 'ademarr · https://linkedin.test/ademarr' },
      { label: 'Related (sister)', value: 'Maria' },
      { label: 'Date (anniversary)', value: '2020-01-02' },
    ]);
    // Nothing empty is listed: no blank organization, job title or birthday.
    expect(cards[0]!.fields.map((f) => f.label)).not.toContain('Organization');
    expect(cards[0]!.fields.every((f) => f.value.trim().length > 0)).toBe(true);
    // The identifiers apart, with the card's own labels; the rest are the card's details.
    expect(cards[0]!.identifiers).toEqual([
      { kind: 'phone', value: '+15552710136', label: 'mobile' },
      { kind: 'phone', value: '+15558150198', label: 'work' },
    ]);
    expect(cards[0]!.details).toEqual(cards[0]!.fields.slice(2));
  } finally {
    db.close();
  }
});

/** The one Contact a card's record went into. */
function contactOf(db: Db, record: SourceRecord): string {
  return (
    db.prepare('SELECT contact_id FROM contact_source_cards WHERE record_id=?').get(record.id) as {
      contact_id: string;
    }
  ).contact_id;
}

it('names the organization from the Contact’s own Apple or Google card, trimmed', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const apple = fixturePayload('org-apple', 'apple-contacts');
    if (apple.source !== 'apple-contacts') throw Error('fixture');
    apple.displayName = 'Jonas Berg';
    apple.identifiers = [
      { kind: 'email', label: 'work', value: 'jonas@northwind.example', normalizedValue: 'jonas@northwind.example' },
    ];
    apple.fields = { ...apple.fields, organization: '  Northwind  ' };
    const appleRecord = insert(db, apple);
    const google = fixturePayload('org-google', 'google-contacts');
    if (google.source !== 'google-contacts') throw Error('fixture');
    google.displayName = 'Lena Park';
    google.identifiers = [
      { kind: 'email', label: null, value: 'lena@acme.example', normalizedValue: 'lena@acme.example' },
    ];
    google.fields = { organizations: [{ name: 'Acme', title: 'Designer' }] };
    const googleRecord = insert(db, google);
    await drain(db);

    expect(getContact(db, contactOf(db, appleRecord))!.organization).toBe('Northwind');
    expect(contactOrganization(db, contactOf(db, appleRecord))).toBe('Northwind');
    expect(getContact(db, contactOf(db, googleRecord))!.organization).toBe('Acme');
  } finally {
    db.close();
  }
});

it('has no organization for a blank Apple value, a title-only Google entry or a Contact without a card', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const apple = fixturePayload('blank-apple', 'apple-contacts');
    if (apple.source !== 'apple-contacts') throw Error('fixture');
    apple.displayName = 'Blank Org';
    apple.identifiers = [{ kind: 'email', label: null, value: 'blank@x.example', normalizedValue: 'blank@x.example' }];
    apple.fields = { ...apple.fields, organization: '   ' };
    const appleRecord = insert(db, apple);
    const google = fixturePayload('title-google', 'google-contacts');
    if (google.source !== 'google-contacts') throw Error('fixture');
    google.displayName = 'Title Only';
    google.identifiers = [{ kind: 'email', label: null, value: 'title@y.example', normalizedValue: 'title@y.example' }];
    google.fields = { organizations: [{ title: 'CTO' }] };
    const googleRecord = insert(db, google);
    const mail = fixturePayload('org-mail', 'gmail');
    if (mail.source !== 'gmail') throw Error('fixture');
    mail.participants = [{ role: 'sender', kind: 'email', value: 'sender@z.example', name: 'Mail Only' }];
    insert(db, mail);
    await drain(db);

    expect(getContact(db, contactOf(db, appleRecord))!.organization).toBeNull();
    expect(getContact(db, contactOf(db, googleRecord))!.organization).toBeNull();
    const mailOnly = (
      db
        .prepare("SELECT contact_id FROM contact_identities WHERE identity_kind='email' AND identity_value=?")
        .get('sender@z.example') as { contact_id: string }
    ).contact_id;
    expect(getContact(db, mailOnly)!.organization).toBeNull();
  } finally {
    db.close();
  }
});
