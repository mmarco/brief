import { expect, it } from 'vitest';
import { open, type Db } from '../../db';
import { seedRecord, indexAll } from '../../db/rag/testing';
import { projectionStatus } from '../../db/source/sourceProjection';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from '../../db/contacts/contactProjection';
import { createContact } from '../../db/contacts/contactShares';
import { setContactAttention } from '../../db/contacts/contactProfiles';
import { contactAttentionOf } from '../../db/contacts/contactGroups';
import { createContactNameReviewsIpc } from './contactNameReviews';
import { registered, withForwards } from './testing/registered';
import { inProcessReader } from './testing/reader';
import { IpcArgumentError } from './registry';

async function unknownSender(db: Db): Promise<string> {
  seedRecord(db, 'gmail', 'ipc-review', {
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
      .prepare(
        "SELECT contact_id FROM contact_identities WHERE identity_kind='email' AND identity_value='ana@example.test'",
      )
      .get() as { contact_id: string }
  ).contact_id;
}

it('validates bounded reads and publishes atomic approval through the IPC registry', async () => {
  const db = open(':memory:');
  try {
    const contactId = await unknownSender(db);
    let announced = 0;
    const invoke = registered(
      withForwards(createContactNameReviewsIpc, {
        db: () => db,
        reader: () => inProcessReader(() => db),
        announceContactsChanged: () => {
          announced++;
        },
        cluster: async () => undefined,
        now: () => 20,
      }),
    );
    const suggestions = await invoke<Promise<Array<{ id: string; name: string }>>>('contactNameSuggestions', contactId);
    expect(suggestions.map((row) => row.name)).toEqual(['Ana Morgan']);
    const identity = { kind: 'email', value: 'ana@example.test' };
    const revision = await invoke<Promise<string>>('contactNameReviewRevision', contactId, identity);
    expect(() => invoke('contactNameSuggestionEvidence', contactId, suggestions[0]!.id, 21)).toThrow(IpcArgumentError);
    const result = await invoke<Promise<{ contactId: string; receiptId: string }>>('approveContactName', {
      contactId,
      identity,
      name: 'Ana Morgan',
      expectedRevision: revision,
    });
    expect(result.contactId).toBe(contactId);
    // Approval without a chosen attention releases the Unknown default: Everyone else, no override (REV-02).
    expect(contactAttentionOf(db, [contactId]).get(contactId)).toMatchObject({ level: 'priorities', explicit: false });
    expect(announced).toBe(1);
  } finally {
    db.close();
  }
});

it('requires explicit target-policy acceptance at activation and queues one cluster pass', async () => {
  const db = open(':memory:');
  try {
    const fromId = await unknownSender(db);
    const targetId = createContact(db, { name: 'Known Ana' }, 10);
    setContactAttention(db, fromId, 'never', 11);
    setContactAttention(db, targetId, 'always', 12);
    let clusterCalls = 0;
    const invoke = registered(
      withForwards(createContactNameReviewsIpc, {
        db: () => db,
        reader: () => inProcessReader(() => db),
        announceContactsChanged: () => undefined,
        cluster: async () => {
          clusterCalls++;
        },
        now: () => 20,
      }),
    );
    const preview = await invoke<Promise<import('../../shared/web/contactRecognition').NameLinkPreview>>(
      'previewContactNameLink',
      fromId,
      targetId,
      { kind: 'email', value: 'ana@example.test' },
    );
    expect(preview.explicitPolicyConflict).toBe(true);
    await expect(invoke<Promise<unknown>>('confirmContactNameLink', preview, false)).rejects.toThrow('policy-conflict');
    expect(
      await invoke<Promise<{ contactId: string; pending: true }>>('confirmContactNameLink', preview, true),
    ).toEqual({ contactId: targetId, pending: true });
    expect(clusterCalls).toBe(1);
    expect(contactAttentionOf(db, [targetId]).get(targetId)?.level).toBe('always');
  } finally {
    db.close();
  }
});
