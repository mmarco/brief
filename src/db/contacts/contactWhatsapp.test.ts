/**
 * WhatsApp parties in the Contacts projection (add-whatsapp-source): a phone
 * JID is an E.164 phone identity that consolidates with iMessage and card
 * phones under the existing rules, the card's name wins over WhatsApp's
 * observed name, the user's own number is self, and an unresolved LID is its
 * own handle identity.
 */
import { expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import { putSourceRecord, type SourceRecord } from '../source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from '../source/sourceRetrieval';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { normalizeContent } from '../../shared/node/contentNormalization';
import { enqueueProjection, projectionStatus } from '../source/sourceProjection';
import { CONTACT_TARGET, stepContactProjection, contactProjectionStatus } from './contactProjection';
import { getContact } from './contacts';
import { contactByIdentity, recordContacts, rowPerson } from './recordContacts';
import { chatRecipientSuggestions } from '../chat/chatRecipients';
import type { SourcePayload, SourcePayloads, WhatsappParty } from '../../source/contract';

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
async function drain(db: Db): Promise<void> {
  for (let i = 0; i < 40; i++) {
    await stepContactProjection(db, 'US');
    if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) return;
  }
  throw Error('contact projection did not settle');
}
const party = (value: string, name: string | null, kind: 'phone' | 'handle' = 'phone'): WhatsappParty => ({
  jid: kind === 'phone' ? `${value.slice(1)}@s.whatsapp.net` : `${value.slice(4)}@lid`,
  kind,
  value,
  name,
});
const ME = party('+14155552699', null);
function whatsapp(id: string, sender: WhatsappParty, chat = '14155552671@s.whatsapp.net'): SourcePayload {
  const p = fixturePayload(id, 'whatsapp') as SourcePayloads['whatsapp'];
  return {
    ...p,
    nativeKey: JSON.stringify([chat, id]),
    chatKey: chat,
    chat: { kind: 'direct', name: sender.name ?? '', members: [sender] },
    participants: [
      { role: 'sender', self: false, party: sender },
      { role: 'to', self: true, party: ME },
    ],
  };
}
const contactOf = (db: Db, value: string): string | undefined =>
  (
    db.prepare('SELECT contact_id FROM contact_identities WHERE identity_value=?').get(value) as
      { contact_id: string } | undefined
  )?.contact_id;

it('a WhatsApp phone joins the iMessage party and the card with that phone; the card name wins', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const card = fixturePayload('card-ana', 'apple-contacts') as SourcePayloads['apple-contacts'];
    insert(db, {
      ...card,
      displayName: 'Ana Silva (card)',
      identifiers: [{ label: 'mobile', value: '+1 (415) 555-2671', kind: 'phone', normalizedValue: '+14155552671' }],
    });
    const imsg = fixturePayload('i1', 'imessage') as SourcePayloads['imessage'];
    const h = { handle: '+14155552671', kind: 'phone' as const, value: '+14155552671' };
    insert(db, {
      ...imsg,
      chat: { ...imsg.chat, members: [h] },
      participants: [
        { role: 'sender', self: false, handle: h },
        { role: 'to', self: true, handle: null },
      ],
    });
    insert(db, whatsapp('w1', party('+14155552671', 'Aninha')));
    await drain(db);
    const id = contactOf(db, '+14155552671');
    expect(id).toBeDefined();
    expect(getContact(db, id!)?.displayName).toBe('Ana Silva (card)');
    expect(getContact(db, id!)?.contentCount).toBe(2);
  } finally {
    db.close();
  }
});

it("the user's own number is self and never a Contact; an unresolved LID is its own identity", async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    insert(db, whatsapp('w2', party('lid:99887766', "Ben's phone", 'handle'), '99887766@lid'));
    await drain(db);
    expect(contactOf(db, '+14155552699')).toBeUndefined();
    const ben = contactOf(db, 'lid:99887766');
    expect(ben).toBeDefined();
    expect(getContact(db, ben!)?.displayName).toBe('lid:99887766');
    expect(
      (
        db
          .prepare(
            "SELECT count(*) n FROM contact_identities WHERE identity_kind='phone' AND identity_value='lid:99887766'",
          )
          .get() as { n: number }
      ).n,
    ).toBe(0);
  } finally {
    db.close();
  }
});

it("re-keys a profile's old Brazilian WhatsApp number onto the card, keeping the user's choices", async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const card = fixturePayload('card-lu', 'apple-contacts') as SourcePayloads['apple-contacts'];
    insert(db, {
      ...card,
      displayName: 'Lu Morgan',
      identifiers: [{ label: 'mobile', value: '+55 44 99909-8085', kind: 'phone', normalizedValue: '+5544999098085' }],
    });
    const msg = insert(db, whatsapp('lu1', party('+554499098085', 'lu morgan'), '554499098085@s.whatsapp.net'));
    await drain(db);
    // As a build before this change left it: an identity and a separate Contact on the old form, and the user's choices on it.
    db.prepare("INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('stale','lu morgan',1,1)").run();
    db.prepare(
      "INSERT INTO contact_identities(identity_kind,identity_value,contact_id,display_name,name_source,first_seen_at,updated_at) VALUES('phone','+554499098085','stale','lu morgan','record',1,1)",
    ).run();
    db.prepare("INSERT INTO contact_decisions VALUES('phone','+14155559999','phone','+554499098085','split',1)").run();
    db.prepare("INSERT INTO contact_identity_kinds VALUES('phone','+554499098085','person',1)").run();
    db.prepare("UPDATE source_projection_targets SET recipe='consolidated-identities-v1' WHERE id=?").run(
      CONTACT_TARGET,
    );
    await drain(db);
    const lu = contactOf(db, '+5544999098085');
    expect(getContact(db, lu!)?.displayName).toBe('Lu Morgan');
    expect(contactOf(db, '+554499098085')).toBeUndefined();
    expect(db.prepare("SELECT count(*) n FROM contacts WHERE id='stale'").get()).toEqual({ n: 0 });
    expect(
      rowPerson(recordContacts(db, [msg.id]).get(msg.id), { chat: { kind: 'direct', name: 'lu morgan' } }),
    ).toMatchObject({ name: 'Lu Morgan' });
    expect(db.prepare('SELECT b_value FROM contact_decisions').pluck().all()).toEqual(['+5544999098085']);
    expect(db.prepare('SELECT identity_value FROM contact_identity_kinds').pluck().all()).toEqual(['+5544999098085']);
  } finally {
    db.close();
  }
});

/** Lu's card holds the 9-digit form; a WhatsApp message imported before the change still stores the old form. */
async function luWithOldFormMessage(db: Db): Promise<{ lu: string; msg: SourceRecord }> {
  await stepContactProjection(db, 'US');
  const card = fixturePayload('card-lu', 'apple-contacts') as SourcePayloads['apple-contacts'];
  insert(db, {
    ...card,
    displayName: 'Lu Morgan',
    identifiers: [{ label: 'mobile', value: '+55 44 99909-8085', kind: 'phone', normalizedValue: '+5544999098085' }],
  });
  const msg = insert(db, whatsapp('lu2', party('+554499098085', 'Luzinha'), '554499098085@s.whatsapp.net'));
  await drain(db);
  return { lu: contactOf(db, '+5544999098085')!, msg };
}

it('a stored old-form number still finds its Contact once only the 9-digit identity exists', async () => {
  const db = open(':memory:');
  try {
    const { lu, msg } = await luWithOldFormMessage(db);
    expect(contactOf(db, '+554499098085')).toBeUndefined();
    expect(contactByIdentity(db, '+554499098085')?.id).toBe(lu);
    // Found by the Contact's name, which only the 9-digit identity carries; the stored member is still the old form.
    expect(chatRecipientSuggestions(db, 'whatsapp', msg.account_id, 'Morgan')).toEqual([
      expect.objectContaining({ nativeId: '554499098085@s.whatsapp.net', contactId: lu, label: 'Lu Morgan' }),
    ]);
  } finally {
    db.close();
  }
});

it('a choice made on the old form while Contacts are being re-derived follows it to the 9-digit form', async () => {
  const db = open(':memory:');
  try {
    await luWithOldFormMessage(db);
    // As the window between the recipe change and the last replay allows: a split and a kind still on the old form.
    db.prepare("INSERT INTO contact_decisions VALUES('phone','+14155559999','phone','+554499098085','split',1)").run();
    db.prepare("INSERT INTO contact_identity_kinds VALUES('phone','+554499098085','service',1)").run();
    await stepContactProjection(db, 'US');
    expect(db.prepare('SELECT b_value FROM contact_decisions').pluck().all()).toEqual(['+5544999098085']);
    expect(db.prepare('SELECT identity_value FROM contact_identity_kinds').pluck().all()).toEqual(['+5544999098085']);
  } finally {
    db.close();
  }
});
