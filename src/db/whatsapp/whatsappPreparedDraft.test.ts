import { afterEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { activateWhatsapp, createPairingStore } from './whatsappAccounts';
import { createWhatsappPendingDraft, saveWhatsappPendingDraft } from './whatsappPreparedDraft';

let db: Db | null = null;
afterEach(() => {
  db?.close();
  db = null;
});

it('keeps a verified private new-number proof with saved body edits and refuses stale revisions', () => {
  db = open(':memory:');
  const store = createPairingStore(db, 1);
  const account = activateWhatsapp(db, {
    e164: '+14155552699',
    storeId: store.store_id,
    ownJid: '14155552699@s.whatsapp.net',
    lowerBound: 0,
    now: 1,
  });
  const binding = { accountId: account.id, accountGeneration: account.generation, storeBinding: store.store_epoch };
  const proof = {
    proofKind: 'new-number' as const,
    ...binding,
    selectedIdentity: '+14155550101',
    normalizedPhone: '+14155550101',
    verifiedJid: '14155550101@s.whatsapp.net',
    verifiedAliases: ['14155550101@s.whatsapp.net'],
    draftRevision: 1,
    verifiedAt: 2,
  };
  const created = createWhatsappPendingDraft(db, proof, binding, 3);
  expect(created.body).toBe('');
  expect(created.whatsappPreparation?.recipientProofs[0]?.draftRevision).toBe(1);
  const saved = saveWhatsappPendingDraft(
    db,
    { draftId: created.id, revision: created.revision, body: 'Hello' },
    binding,
    4,
  );
  expect(saved.body).toBe('Hello');
  expect(saved.whatsappPreparation?.recipientProofs[0]?.draftRevision).toBe(2);
  expect(saved.whatsappPreparation?.recipientProofs[0]?.verifiedAt).toBe(2);
  expect(() => saveWhatsappPendingDraft(db!, { draftId: created.id, revision: 1, body: 'stale' }, binding, 5)).toThrow(
    'chat-draft-conflict',
  );
  expect(() =>
    saveWhatsappPendingDraft(
      db!,
      { draftId: created.id, revision: 2, body: 'wrong account' },
      { ...binding, accountId: 'other' },
      5,
    ),
  ).toThrow();
});
