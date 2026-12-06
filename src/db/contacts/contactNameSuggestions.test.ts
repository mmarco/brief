import { expect, it } from 'vitest';
import { open, type Db } from '../index';
import { indexAll, seedRecord } from '../rag/testing';
import { projectionStatus } from '../source/sourceProjection';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from './contactProjection';
import { contactNameSuggestionEvidence, contactNameSuggestions } from './contactNameSuggestions';
import { contactNameReviewRevision, dismissContactNameSuggestion } from './contactNameReviews';
import { getContact } from './contacts';

async function settle(db: Db): Promise<void> {
  await indexAll(db);
  for (let i = 0; i < 30; i++) {
    await stepContactProjection(db, 'US');
    if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) return;
  }
  throw Error('projection did not settle');
}

function sender(db: Db, source: 'gmail' | 'apple-mail' | 'apple-calendar', key: string, name: string): string {
  return seedRecord(db, source, key, {
    edit: (payload) => {
      if (payload.source === 'gmail' || payload.source === 'apple-mail')
        payload.participants = [{ role: 'sender', kind: 'email', value: 'ana@example.test', name }];
      else if (payload.source === 'apple-calendar')
        payload.participants = [
          {
            ...payload.participants[0]!,
            role: 'organizer',
            address: 'ana@example.test',
            value: 'ana@example.test',
            name,
            self: false,
            resource: false,
          },
        ];
    },
  }).id;
}

it('keeps three held source names as distinct unapproved suggestions with bounded provenance', async () => {
  const db = open(':memory:');
  try {
    sender(db, 'gmail', 'g1', 'Ana Morgan');
    sender(db, 'apple-mail', 'a1', 'Ana M.');
    sender(db, 'apple-calendar', 'c1', 'Ana Costa');
    db.prepare("UPDATE source_accounts SET label='Work mail' WHERE source='gmail'").run();
    await settle(db);
    const id = (
      db
        .prepare("SELECT contact_id FROM contact_identities WHERE identity_kind='email' AND identity_value=?")
        .get('ana@example.test') as { contact_id: string }
    ).contact_id;
    expect(getContact(db, id)?.displayName).toBe('ana@example.test');
    const suggestions = contactNameSuggestions(db, id);
    expect(suggestions.flatMap((s) => s.evidence).find((e) => e.source === 'gmail')).toMatchObject({
      accountLabel: 'Work mail',
    });
    expect(suggestions.map((suggestion) => suggestion.name).sort()).toEqual(['Ana Costa', 'Ana M.', 'Ana Morgan']);
    expect(suggestions.every((suggestion) => suggestion.identity.value === 'ana@example.test')).toBe(true);
    expect(suggestions.every((suggestion) => suggestion.evidence.length > 0 && suggestion.evidence.length <= 3)).toBe(
      true,
    );
    expect(suggestions.flatMap((suggestion) => suggestion.evidence.map((evidence) => evidence.source)).sort()).toEqual([
      'apple-calendar',
      'apple-mail',
      'gmail',
    ]);
  } finally {
    db.close();
  }
});

it('bounds alternatives and evidence, and keeps a folded dismissal after later same-name mail', async () => {
  const db = open(':memory:');
  try {
    for (let i = 0; i < 7; i++) sender(db, 'gmail', `variant-${i}`, `Ana Variant ${i}`);
    for (let i = 0; i < 5; i++) sender(db, 'apple-mail', `repeat-${i}`, 'Ana Morgan');
    sender(db, 'gmail', 'placeholder', 'ana@example.test');
    await settle(db);
    const id = (
      db
        .prepare("SELECT contact_id FROM contact_identities WHERE identity_kind='email' AND identity_value=?")
        .get('ana@example.test') as { contact_id: string }
    ).contact_id;
    const suggestions = contactNameSuggestions(db, id);
    expect(suggestions).toHaveLength(5);
    expect(suggestions.every((row) => row.evidence.length <= 3)).toBe(true);
    expect(suggestions.some((row) => row.name === 'ana@example.test')).toBe(false);
    const repeat = suggestions.find((row) => row.name === 'Ana Morgan')!;
    expect(repeat.evidence).toHaveLength(3);
    expect(contactNameSuggestionEvidence(db, id, repeat.id, 100)).toHaveLength(5);
    dismissContactNameSuggestion(db, id, repeat.id, contactNameReviewRevision(db, id, repeat.identity), Date.now());
    sender(db, 'gmail', 'later', 'ANA MORGAN');
    await settle(db);
    expect(contactNameSuggestions(db, id).some((row) => row.name.toLowerCase() === 'ana morgan')).toBe(false);
  } finally {
    db.close();
  }
});

it('shows a surviving current spelling when the newest source is removed', async () => {
  const db = open(':memory:');
  try {
    sender(db, 'gmail', 'old-name', 'Ana Morgan');
    const latestId = sender(db, 'gmail', 'new-name', 'ANA MORGAN');
    await settle(db);
    const id = (
      db
        .prepare("SELECT contact_id FROM contact_identities WHERE identity_kind='email' AND identity_value=?")
        .get('ana@example.test') as { contact_id: string }
    ).contact_id;
    db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(latestId);
    await settle(db);
    expect(contactNameSuggestions(db, id).map((row) => row.name)).toEqual(['Ana Morgan']);
  } finally {
    db.close();
  }
});

it('retains literal hostile suggestion text and enforces the exact name length limit', async () => {
  const db = open(':memory:');
  try {
    const hostile = '<img src=x onerror=alert(1)>';
    sender(db, 'gmail', 'hostile', hostile);
    sender(db, 'gmail', 'max-name', 'A'.repeat(120));
    sender(db, 'gmail', 'too-long', 'B'.repeat(121));
    await settle(db);
    const id = (
      db
        .prepare("SELECT contact_id FROM contact_identities WHERE identity_kind='email' AND identity_value=?")
        .get('ana@example.test') as { contact_id: string }
    ).contact_id;
    expect(contactNameSuggestions(db, id).map((row) => row.name)).toEqual(
      expect.arrayContaining(['&lt;img src=x onerror=alert(1)&gt;', 'A'.repeat(120)]),
    );
    expect(contactNameSuggestions(db, id).some((row) => row.name === 'B'.repeat(121))).toBe(false);
  } finally {
    db.close();
  }
});
