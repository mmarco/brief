import { expect, it } from 'vitest';
import { open, type Db } from '../index';
import { indexAll, seedRecord } from '../rag/testing';
import { projectionStatus } from '../source/sourceProjection';
import { contactAttentionOf, setDefaultLevels } from './contactGroups';
import { contactRecognitionOf } from './contactRecognition';
import { resolveContactId } from './contactClustering';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from './contactProjection';
import { setContactAttention, updateContactProfile } from './contactProfiles';
import {
  approveContactName,
  confirmContactNameLink,
  contactNameReviewRevision,
  previewContactNameLink,
  undoContactNameReview,
} from './contactNameReviews';
import { attachIdentity, createContact, setIdentityHolders } from './contactShares';

async function unknownSender(db: Db): Promise<string> {
  seedRecord(db, 'gmail', 'review-sender', {
    edit: (payload) => {
      if (payload.source === 'gmail')
        payload.participants = [{ role: 'sender', kind: 'email', value: 'ana@example.test', name: 'Ana Morgan' }];
    },
  });
  await indexAll(db);
  for (let i = 0; i < 30; i++) {
    await stepContactProjection(db, 'US');
    if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) break;
  }
  return (
    db
      .prepare("SELECT contact_id FROM contact_identities WHERE identity_kind='email' AND identity_value=?")
      .get('ana@example.test') as { contact_id: string }
  ).contact_id;
}

const identity = { kind: 'email' as const, value: 'ana@example.test' };

it('approval without a chosen attention writes no override', async () => {
  const db = open(':memory:');
  try {
    const contactId = await unknownSender(db);
    const expectedRevision = contactNameReviewRevision(db, contactId, identity);
    const result = approveContactName(db, { contactId, identity, name: 'Ana Morgan', expectedRevision }, Date.now());
    expect(result.contactId).toBe(contactId);
    expect(contactRecognitionOf(db, [contactId]).get(contactId)).toMatchObject({ status: 'known', nameKnown: true });
    expect(contactAttentionOf(db, [contactId]).get(contactId)).toEqual({
      level: 'priorities',
      explicit: false,
      source: { kind: 'everyone' },
      inherited: { level: 'priorities', source: { kind: 'everyone' } },
    });
    expect(
      db
        .prepare(
          'SELECT name,known_by_user,attention_override FROM contact_profiles WHERE local_id=(SELECT local_id FROM contact_name_review_receipts WHERE id=?)',
        )
        .get(result.receiptId),
    ).toEqual({ name: 'Ana Morgan', known_by_user: 1, attention_override: null });
    undoContactNameReview(db, result.receiptId, Date.now());
    expect(contactRecognitionOf(db, [contactId]).get(contactId)).toMatchObject({ status: 'unknown', nameKnown: false });
    expect(
      db
        .prepare(
          'SELECT name,known_by_user,attention_override FROM contact_profiles WHERE local_id=(SELECT local_id FROM contact_name_review_receipts WHERE id=?)',
        )
        .get(result.receiptId),
    ).toEqual({ name: null, known_by_user: 0, attention_override: null });
  } finally {
    db.close();
  }
});

it("approval with attention 'never' saves an explicit Never", async () => {
  const db = open(':memory:');
  try {
    const contactId = await unknownSender(db);
    approveContactName(
      db,
      {
        contactId,
        identity,
        name: 'Ana Morgan',
        attention: 'never',
        expectedRevision: contactNameReviewRevision(db, contactId, identity),
      },
      10,
    );
    expect(contactRecognitionOf(db, [contactId]).get(contactId)?.status).toBe('known');
    expect(contactAttentionOf(db, [contactId]).get(contactId)).toEqual({
      level: 'never',
      explicit: true,
      source: { kind: 'personal' },
      inherited: { level: 'priorities', source: { kind: 'everyone' } },
    });
  } finally {
    db.close();
  }
});

it('undo after an approval that wrote nothing restores prior values', async () => {
  const db = open(':memory:');
  try {
    const contactId = await unknownSender(db);
    const before = contactAttentionOf(db, [contactId]).get(contactId);
    expect(before).toMatchObject({ level: 'never', explicit: false, source: { kind: 'unknown' } });
    const result = approveContactName(
      db,
      {
        contactId,
        identity,
        name: 'Ana Morgan',
        expectedRevision: contactNameReviewRevision(db, contactId, identity),
      },
      10,
    );
    expect(
      db.prepare('SELECT prior_attention FROM contact_name_review_receipts WHERE id=?').get(result.receiptId),
    ).toEqual({ prior_attention: null });
    undoContactNameReview(db, result.receiptId, 11);
    expect(contactRecognitionOf(db, [contactId]).get(contactId)).toMatchObject({ status: 'unknown', nameKnown: false });
    expect(
      db
        .prepare(
          'SELECT name,known_by_user,attention_override FROM contact_profiles WHERE local_id=(SELECT local_id FROM contact_name_review_receipts WHERE id=?)',
        )
        .get(result.receiptId),
    ).toEqual({ name: null, known_by_user: 0, attention_override: null });
    expect(contactAttentionOf(db, [contactId]).get(contactId)).toEqual(before);
  } finally {
    db.close();
  }
});

it('preserves an existing explicit Always, accepts deliberate priorities, and refuses stale undo', async () => {
  const db = open(':memory:');
  try {
    const contactId = await unknownSender(db);
    setContactAttention(db, contactId, 'always', Date.now());
    const first = approveContactName(
      db,
      {
        contactId,
        identity,
        name: 'Ana Morgan',
        expectedRevision: contactNameReviewRevision(db, contactId, identity),
      },
      Date.now(),
    );
    expect(contactAttentionOf(db, [contactId]).get(contactId)?.level).toBe('always');
    const second = approveContactName(
      db,
      {
        contactId,
        identity,
        name: 'Ana Costa',
        attention: 'priorities',
        expectedRevision: contactNameReviewRevision(db, contactId, identity),
      },
      Date.now(),
    );
    expect(contactAttentionOf(db, [contactId]).get(contactId)?.level).toBe('priorities');
    updateContactProfile(db, contactId, { name: 'Chosen Later' }, Date.now());
    expect(() => undoContactNameReview(db, second.receiptId, Date.now())).toThrow('stale');
    expect(() => undoContactNameReview(db, first.receiptId, Date.now())).toThrow('stale');
  } finally {
    db.close();
  }
});

it('validates the exact 120-character boundary and rolls back on receipt failure', async () => {
  const db = open(':memory:');
  try {
    const contactId = await unknownSender(db);
    const expectedRevision = contactNameReviewRevision(db, contactId, identity);
    expect(() => approveContactName(db, { contactId, identity, name: 'A'.repeat(121), expectedRevision }, 1)).toThrow(
      'name-too-long',
    );
    db.prepare(
      "CREATE TRIGGER refuse_review BEFORE INSERT ON contact_name_review_receipts BEGIN SELECT RAISE(ABORT,'receipt-refused'); END",
    ).run();
    expect(() => approveContactName(db, { contactId, identity, name: 'A'.repeat(120), expectedRevision }, 2)).toThrow(
      'receipt-refused',
    );
    expect(db.prepare('SELECT count(*) n FROM contact_profiles').get()).toEqual({ n: 0 });
    expect(contactRecognitionOf(db, [contactId]).get(contactId)?.status).toBe('unknown');
  } finally {
    db.close();
  }
});

it('links only the selected identity to a named Always target through a pending holder decision', async () => {
  const db = open(':memory:');
  try {
    const fromId = await unknownSender(db);
    const other = { kind: 'email' as const, value: 'ana.other@example.test' };
    attachIdentity(db, fromId, other, 'move', 10);
    const currentFromId = resolveContactId(db, fromId);
    const targetId = createContact(db, { name: 'Chosen Ana' }, 11);
    setContactAttention(db, targetId, 'always', 12);
    const preview = previewContactNameLink(db, fromId, targetId, identity);
    expect(preview).toMatchObject({
      fromId: currentFromId,
      fromName: 'ana.other@example.test',
      fromAttention: { level: 'never', source: { kind: 'unknown' } },
      targetId,
      targetName: 'Chosen Ana',
      targetAttention: { level: 'always' },
      identityEvidence: [{ source: 'gmail', account: 'gmail', records: 1, cards: 0 }],
      identityEvidenceTruncated: false,
      explicitPolicyConflict: false,
    });
    expect(() =>
      confirmContactNameLink(
        db,
        {
          ...preview,
          targetAttention: { ...preview.targetAttention, level: 'never' },
        },
        13,
      ),
    ).toThrow('stale-review');
    expect(confirmContactNameLink(db, preview, 13)).toEqual({ contactId: targetId, pending: true });
    expect(
      db
        .prepare('SELECT count(*) n FROM contact_shares WHERE identity_kind=? AND identity_value=?')
        .get(other.kind, other.value),
    ).toEqual({ n: 1 });
    expect(
      db
        .prepare('SELECT count(*) n FROM contact_shares WHERE identity_kind=? AND identity_value=?')
        .get(identity.kind, identity.value),
    ).toEqual({ n: 1 });
    expect(contactAttentionOf(db, [targetId]).get(targetId)?.level).toBe('always');
    expect(
      db
        .prepare('SELECT contact_id FROM contact_identities WHERE identity_kind=? AND identity_value=?')
        .get(other.kind, other.value),
    ).toEqual({ contact_id: currentFromId });
  } finally {
    db.close();
  }
});

it('requires an explicit target-policy choice for an unknown source override and rejects stale or shared shortcuts', async () => {
  const db = open(':memory:');
  try {
    const fromId = await unknownSender(db);
    const targetId = createContact(db, { name: 'Chosen Ana' }, 11);
    setContactAttention(db, fromId, 'never', 12);
    setContactAttention(db, targetId, 'always', 13);
    const conflict = previewContactNameLink(db, fromId, targetId, identity);
    expect(conflict.explicitPolicyConflict).toBe(true);
    expect(() => confirmContactNameLink(db, conflict, 14)).toThrow('policy-conflict');
    setContactAttention(db, targetId, 'priorities', 15);
    expect(() => confirmContactNameLink(db, conflict, 16, true)).toThrow('stale-review');
    const current = previewContactNameLink(db, fromId, targetId, identity);
    expect(confirmContactNameLink(db, current, 17, true)).toEqual({ contactId: targetId, pending: true });
    expect(contactAttentionOf(db, [targetId]).get(targetId)?.level).toBe('priorities');
    expect(() => confirmContactNameLink(db, current, 18, true)).toThrow('stale-review');
  } finally {
    db.close();
  }
  const db2 = open(':memory:');
  try {
    const fromId = await unknownSender(db2);
    const targetId = createContact(db2, { name: 'Target' }, 11);
    setIdentityHolders(db2, identity, [fromId, targetId], null, 12);
    expect(() => previewContactNameLink(db2, fromId, targetId, identity)).toThrow('shared-identity');
  } finally {
    db2.close();
  }
});

it('rejects a review after a current card arrives and retains approval when that card is removed', async () => {
  const db = open(':memory:');
  try {
    const originalId = await unknownSender(db);
    const staleRevision = contactNameReviewRevision(db, originalId, identity);
    const card = seedRecord(db, 'apple-contacts', 'review-card', {
      edit: (payload) => {
        if (payload.source !== 'apple-contacts') return;
        payload.displayName = 'Source Ana';
        payload.title = 'Source Ana';
        payload.identifiers = [
          { kind: 'email', label: 'work', value: identity.value, normalizedValue: identity.value },
        ];
      },
    });
    await indexAll(db);
    for (let i = 0; i < 30; i++) {
      await stepContactProjection(db, 'US');
      if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) break;
    }
    expect(() =>
      approveContactName(
        db,
        { contactId: originalId, identity, name: 'Chosen Ana', expectedRevision: staleRevision },
        30,
      ),
    ).toThrow('stale-review');
    const currentId = resolveContactId(db, originalId);
    const result = approveContactName(
      db,
      {
        contactId: currentId,
        identity,
        name: 'Chosen Ana',
        expectedRevision: contactNameReviewRevision(db, currentId, identity),
      },
      31,
    );
    db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(card.id);
    await indexAll(db);
    for (let i = 0; i < 30; i++) {
      await stepContactProjection(db, 'US');
      if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) break;
    }
    const finalId = resolveContactId(db, result.contactId);
    expect(contactRecognitionOf(db, [finalId]).get(finalId)).toMatchObject({ status: 'known', nameKnown: true });
    expect(
      db
        .prepare(
          'SELECT name,known_by_user FROM contact_profiles WHERE local_id=(SELECT local_id FROM contact_name_review_receipts WHERE id=?)',
        )
        .get(result.receiptId),
    ).toEqual({ name: 'Chosen Ana', known_by_user: 1 });
    expect(contactAttentionOf(db, [finalId]).get(finalId)).toMatchObject({ level: 'priorities', explicit: false });
  } finally {
    db.close();
  }
});

it('refuses Undo after the reviewed identity changes holder', async () => {
  const db = open(':memory:');
  try {
    const contactId = await unknownSender(db);
    const approval = approveContactName(
      db,
      { contactId, identity, name: 'Chosen Ana', expectedRevision: contactNameReviewRevision(db, contactId, identity) },
      10,
    );
    const targetId = createContact(db, { name: 'Other Ana' }, 11);
    setIdentityHolders(db, identity, [targetId], null, 12);
    expect(() => undoContactNameReview(db, approval.receiptId, 13)).toThrow('stale-review');
    expect(db.prepare('SELECT undone_at FROM contact_name_review_receipts WHERE id=?').get(approval.receiptId)).toEqual(
      { undone_at: null },
    );
  } finally {
    db.close();
  }
});

it('rejects approval when an inherited Contact policy changes after preview', async () => {
  const db = open(':memory:');
  try {
    const contactId = await unknownSender(db);
    const expectedRevision = contactNameReviewRevision(db, contactId, identity);
    setDefaultLevels(db, { unknown: 'forward' }, 21);
    expect(contactAttentionOf(db, [contactId]).get(contactId)?.level).toBe('always');
    expect(() => approveContactName(db, { contactId, identity, name: 'Chosen Ana', expectedRevision }, 22)).toThrow(
      'stale-review',
    );
    expect(db.prepare('SELECT count(*) n FROM contact_name_review_receipts').get()).toEqual({ n: 0 });
  } finally {
    db.close();
  }
});
