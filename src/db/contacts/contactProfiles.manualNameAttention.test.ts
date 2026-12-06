import { expect, it } from 'vitest';
import { open, type Db } from '../index';
import { indexAll, seedRecord } from '../rag/testing';
import { projectionStatus } from '../source/sourceProjection';
import { contactAttentionOf, setDefaultLevels } from './contactGroups';
import { contactRecognitionOf } from './contactRecognition';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from './contactProjection';
import { profileOfContact, setContactAttention, updateContactProfile } from './contactProfiles';
import { createContact } from './contactShares';

async function unknownSender(db: Db): Promise<string> {
  seedRecord(db, 'gmail', 'manual-name-sender', {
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

it('first manual naming makes an Unknown Contact known without writing an override', async () => {
  const db = open(':memory:');
  try {
    const id = await unknownSender(db);
    expect(contactRecognitionOf(db, [id]).get(id)?.status).toBe('unknown');
    expect(contactAttentionOf(db, [id]).get(id)).toMatchObject({ level: 'never', source: { kind: 'unknown' } });
    expect(profileOfContact(db, id)).toBeNull();
    updateContactProfile(db, id, { name: 'Ana Morgan' }, 2);
    expect(contactRecognitionOf(db, [id]).get(id)?.status).toBe('known');
    expect(profileOfContact(db, id)).toMatchObject({ name: 'Ana Morgan', known_by_user: 1, attention_override: null });
    expect(contactAttentionOf(db, [id]).get(id)).toEqual({
      level: 'priorities',
      explicit: false,
      source: { kind: 'everyone' },
      inherited: { level: 'priorities', source: { kind: 'everyone' } },
    });
  } finally {
    db.close();
  }
});

it('a failed naming leaves name, known_by_user and override unchanged', async () => {
  const db = open(':memory:');
  try {
    const id = await unknownSender(db);
    // A profile already exists (a relationship), so the failed write has values to keep.
    updateContactProfile(db, id, { relationship: 'Colleague' }, 1);
    db.prepare(
      "CREATE TRIGGER refuse_name BEFORE UPDATE OF name ON contact_profiles WHEN NEW.name IS NOT NULL BEGIN SELECT RAISE(ABORT,'name-refused'); END",
    ).run();
    expect(() => updateContactProfile(db, id, { name: 'Ana Morgan' }, 2)).toThrow('name-refused');
    expect(contactRecognitionOf(db, [id]).get(id)?.status).toBe('unknown');
    expect(profileOfContact(db, id)).toMatchObject({
      name: null,
      known_by_user: 0,
      attention_override: null,
      relationship: 'Colleague',
      updated_at: 1,
    });
  } finally {
    db.close();
  }
});

it.each(['always', 'priorities', 'never'] as const)(
  'preserves an Unknown Contact’s explicit %s when manually naming them',
  async (attention) => {
    const db = open(':memory:');
    try {
      const id = await unknownSender(db);
      setContactAttention(db, id, attention, 1);
      updateContactProfile(db, id, { name: 'Ana Morgan' }, 2);
      expect(profileOfContact(db, id)?.attention_override).toBe(attention);
      expect(contactAttentionOf(db, [id]).get(id)).toMatchObject({ level: attention, explicit: true });
    } finally {
      db.close();
    }
  },
);

it('preserves an explicit choice held by a secondary local profile', async () => {
  const db = open(':memory:');
  try {
    const id = await unknownSender(db);
    setContactAttention(db, id, null, 1);
    db.prepare(
      "INSERT INTO contact_profiles(local_id,origin,attention_override,created_at,updated_at) VALUES('folded-local','edited','priorities',2,2)",
    ).run();
    db.prepare(
      "INSERT INTO contact_identities(identity_kind,identity_value,contact_id,first_seen_at,updated_at) VALUES('local','folded-local',?,2,2)",
    ).run(id);
    updateContactProfile(db, id, { name: 'Ana Morgan' }, 3);
    expect(profileOfContact(db, id)?.attention_override).toBe('priorities');
    expect(contactAttentionOf(db, [id]).get(id)).toMatchObject({ level: 'priorities', explicit: true });
  } finally {
    db.close();
  }
});

it('keeps a user-created Known Contact on its inherited Everyone setting after a manual rename', () => {
  const db = open(':memory:');
  try {
    const id = createContact(
      db,
      { name: 'Ana', identities: [{ kind: 'email', value: 'ana@example.test', placement: 'move' }] },
      1,
    );
    setDefaultLevels(db, { everyone: 'forward' }, 1);
    expect(contactRecognitionOf(db, [id]).get(id)?.status).toBe('known');
    updateContactProfile(db, id, { name: 'Ana Morgan' }, 2);
    expect(profileOfContact(db, id)?.attention_override).toBeNull();
    expect(contactAttentionOf(db, [id]).get(id)).toMatchObject({ level: 'always', explicit: false });
  } finally {
    db.close();
  }
});

it('keeps a current source-card Known Contact on its inherited Everyone setting after a manual rename', async () => {
  const db = open(':memory:');
  try {
    const record = seedRecord(db, 'apple-contacts', 'known-card', {
      edit: (payload) => {
        if (payload.source !== 'apple-contacts') return;
        payload.displayName = 'Ana';
        payload.identifiers = [
          { kind: 'email', label: 'work', value: 'ana@example.test', normalizedValue: 'ana@example.test' },
        ];
      },
    });
    await indexAll(db);
    for (let i = 0; i < 30; i++) {
      await stepContactProjection(db, 'US');
      if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) break;
    }
    const id = (
      db
        .prepare("SELECT contact_id FROM contact_identities WHERE identity_kind='card' AND identity_value=?")
        .get(record.id) as { contact_id: string }
    ).contact_id;
    setDefaultLevels(db, { everyone: 'forward' }, 1);
    expect(contactRecognitionOf(db, [id]).get(id)?.status).toBe('known');
    updateContactProfile(db, id, { name: 'Ana Morgan' }, 2);
    expect(profileOfContact(db, id)?.attention_override).toBeNull();
    expect(contactAttentionOf(db, [id]).get(id)).toMatchObject({ level: 'always', explicit: false });
  } finally {
    db.close();
  }
});
