import { expect, it } from 'vitest';
import { open, type Db } from '../index';
import { indexAll, seedRecord } from '../rag/testing';
import { beginSourceDisconnect, finishSourceAccountDeletion, removeSourceRecords } from '../source/sourceRetention';
import { projectionStatus } from '../source/sourceProjection';
import { contactRecognitionOf } from './contactRecognition';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from './contactProjection';
import { contactNameSuggestions } from './contactNameSuggestions';
import { approveContactName, contactNameReviewRevision, dismissContactNameSuggestion } from './contactNameReviews';

async function settle(db: Db): Promise<void> {
  await indexAll(db);
  for (let i = 0; i < 30; i++) {
    await stepContactProjection(db, 'US');
    if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) return;
  }
  throw Error('projection did not settle');
}

function sender(db: Db, accountKey: string, key: string, name: string) {
  return seedRecord(db, 'gmail', key, {
    accountKey,
    edit: (payload) => {
      if (payload.source === 'gmail')
        payload.participants = [{ role: 'sender', kind: 'email', value: 'ana@example.test', name }];
    },
  });
}

it('deletes only orphaned source names in bounded retention pages while retaining other-account evidence and user decisions', async () => {
  const db = open(':memory:');
  try {
    const a = sender(db, 'A', 'a-name', 'Ana Morgan');
    const b = sender(db, 'B', 'b-name', 'ANA MORGAN');
    sender(db, 'A', 'a-other', 'Ana Costa');
    await settle(db);
    const contactId = (
      db
        .prepare(
          "SELECT contact_id FROM contact_identities WHERE identity_kind='email' AND identity_value='ana@example.test'",
        )
        .get() as { contact_id: string }
    ).contact_id;
    const suggestions = contactNameSuggestions(db, contactId);
    const dismissed = suggestions.find((row) => row.name === 'Ana Costa')!;
    dismissContactNameSuggestion(
      db,
      contactId,
      dismissed.id,
      contactNameReviewRevision(db, contactId, dismissed.identity),
      10,
    );
    const chosen = approveContactName(
      db,
      {
        contactId,
        identity: { kind: 'email', value: 'ana@example.test' },
        name: 'Chosen Ana',
        expectedRevision: contactNameReviewRevision(db, contactId, { kind: 'email', value: 'ana@example.test' }),
      },
      11,
    );

    beginSourceDisconnect(db, 'gmail', 'delete', a.account_id);
    expect(removeSourceRecords(db, 'gmail', a.account_id)).toBe(2);
    finishSourceAccountDeletion(db, 'gmail', a.account_id);
    expect(db.prepare('SELECT name_key FROM contact_name_suggestions ORDER BY name_key').all()).toEqual([
      { name_key: 'ana morgan' },
    ]);
    expect(db.prepare('SELECT account_id FROM contact_name_suggestion_evidence').all()).toEqual([
      { account_id: b.account_id },
    ]);
    expect(contactNameSuggestions(db, contactId).map((row) => row.name)).toEqual(['ANA MORGAN']);

    beginSourceDisconnect(db, 'gmail', 'delete', b.account_id);
    expect(removeSourceRecords(db, 'gmail', b.account_id)).toBe(1);
    finishSourceAccountDeletion(db, 'gmail', b.account_id);
    expect(db.prepare('SELECT count(*) n FROM contact_name_suggestions').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT count(*) n FROM contact_name_suggestion_evidence').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT count(*) n FROM contact_name_dismissals').get()).toEqual({ n: 1 });
    expect(db.prepare('SELECT count(*) n FROM contact_name_review_receipts WHERE id=?').get(chosen.receiptId)).toEqual({
      n: 1,
    });
    await settle(db);
    expect(contactRecognitionOf(db, [contactId]).get(contactId)?.status).toBe('known');
  } finally {
    db.close();
  }
});

it('retained disconnect keeps held name evidence and suggestions', async () => {
  const db = open(':memory:');
  try {
    const record = sender(db, 'kept', 'keep-name', 'Ana Morgan');
    await settle(db);
    beginSourceDisconnect(db, 'gmail', 'keep', record.account_id);
    expect(db.prepare('SELECT count(*) n FROM contact_name_suggestions').get()).toEqual({ n: 1 });
    expect(db.prepare('SELECT count(*) n FROM contact_name_suggestion_evidence').get()).toEqual({ n: 1 });
  } finally {
    db.close();
  }
});
