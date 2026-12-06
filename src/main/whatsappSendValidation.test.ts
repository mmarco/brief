import { expect, it, vi } from 'vitest';
import { validateWhatsappSend, verifyWhatsappRecipients } from './whatsappSendValidation';
import { open } from '../db';
import { activateWhatsapp, createPairingStore } from '../db/whatsapp/whatsappAccounts';
import { findVerifiedWhatsappDirect } from './whatsappSendValidation';

const accountJid = '15555550000@s.whatsapp.net';
const storeBinding = 'epoch-1';
const phone = '14155552671';
const input = { protocolVersion: 1 as const, accountJid, storeBinding, phone };
const binding = { accountId: 'account-1', accountJid, accountGeneration: 4, storeBinding, draftRevision: 2 };

it('checks only the selected number after explicit invocation and binds its proof to current state', async () => {
  const helper = vi.fn().mockResolvedValue({
    ...input,
    verified: true,
    targetJid: `${phone}@s.whatsapp.net`,
    phoneJid: `${phone}@s.whatsapp.net`,
  });
  const current = vi.fn().mockReturnValue(binding);
  const proofs = await verifyWhatsappRecipients(input, {
    ...binding,
    selectedIdentity: `+${phone}`,
    region: 'US',
    helper: { verifyRecipients: helper },
    current,
    now: () => 1234,
  });
  expect(helper).toHaveBeenCalledOnce();
  expect(helper).toHaveBeenCalledWith(input, expect.anything());
  expect(proofs).toEqual([
    {
      proofKind: 'new-number',
      accountId: binding.accountId,
      accountGeneration: binding.accountGeneration,
      storeBinding,
      draftRevision: binding.draftRevision,
      selectedIdentity: `+${phone}`,
      normalizedPhone: `+${phone}`,
      verifiedJid: `${phone}@s.whatsapp.net`,
      verifiedAliases: [`${phone}@s.whatsapp.net`],
      verifiedAt: 1234,
    },
  ]);
});

it('refuses inconclusive registration, conflicting identity and stale account or draft', async () => {
  const helper = vi.fn().mockResolvedValue({ ...input, verified: false });
  const context = {
    ...binding,
    selectedIdentity: `+${phone}`,
    region: 'US',
    helper: { verifyRecipients: helper },
    current: () => binding,
    now: () => 1234,
  };
  await expect(verifyWhatsappRecipients(input, context)).rejects.toThrow('whatsapp-recipient-unavailable');
  helper.mockResolvedValue({ ...input, verified: true, targetJid: 'somebody@lid' });
  await expect(verifyWhatsappRecipients(input, { ...context, selectedIdentity: 'another@lid' })).rejects.toThrow(
    'whatsapp-recipient-conflict',
  );
  helper.mockResolvedValue({ ...input, verified: true, targetJid: `${phone}@s.whatsapp.net` });
  await expect(
    verifyWhatsappRecipients(input, { ...context, current: () => ({ ...binding, draftRevision: 3 }) }),
  ).rejects.toThrow('whatsapp-recipient-stale');
});

it('rejects a helper result for another phone, store, or protocol', async () => {
  const helper = vi.fn();
  const context = {
    ...binding,
    selectedIdentity: `+${phone}`,
    region: 'US',
    helper: { verifyRecipients: helper },
    current: () => binding,
    now: () => 1234,
  };
  for (const changed of [{ phone: '14155552672' }, { storeBinding: 'other' }, { protocolVersion: 2 }]) {
    helper.mockResolvedValueOnce({ ...input, ...changed, verified: true, targetJid: `${phone}@s.whatsapp.net` });
    await expect(verifyWhatsappRecipients(input, context)).rejects.toThrow('whatsapp-recipient-conflict');
  }
});

it('never accepts a different phone JID as the selected recipient, even with a matching phone echo', async () => {
  const helper = vi.fn();
  const context = {
    ...binding,
    selectedIdentity: `+${phone}`,
    region: 'US',
    helper: { verifyRecipients: helper },
    current: () => binding,
    now: () => 1234,
  };
  for (const phoneJid of [undefined, `${phone}@s.whatsapp.net`]) {
    helper.mockResolvedValueOnce({
      ...input,
      verified: true,
      targetJid: '14155552672@s.whatsapp.net',
      ...(phoneJid ? { phoneJid } : {}),
    });
    await expect(verifyWhatsappRecipients(input, context)).rejects.toThrow('whatsapp-recipient-conflict');
  }
  expect(helper).toHaveBeenCalledTimes(2);
});

it('accepts an LID only when the helper echoes the selected phone JID', async () => {
  const lid = '441122@lid';
  const helper = vi.fn().mockResolvedValue({
    ...input,
    verified: true,
    targetJid: lid,
    phoneJid: `${phone}@s.whatsapp.net`,
  });
  const proof = await verifyWhatsappRecipients(input, {
    ...binding,
    selectedIdentity: `+${phone}`,
    region: 'US',
    helper: { verifyRecipients: helper },
    current: () => binding,
    now: () => 1234,
  });
  expect(proof[0]).toMatchObject({
    verifiedJid: lid,
    verifiedAliases: [lid, `${phone}@s.whatsapp.net`],
  });
});

it('rejects a delayed reply after the draft revision changes', async () => {
  let finish!: (value: unknown) => void;
  const helper = vi.fn().mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  let current = binding;
  const promise = verifyWhatsappRecipients(input, {
    ...binding,
    selectedIdentity: `+${phone}`,
    region: 'US',
    helper: { verifyRecipients: helper },
    current: () => current,
    now: () => 1234,
  });
  await vi.waitFor(() => expect(helper).toHaveBeenCalledOnce());
  current = { ...binding, draftRevision: 3 };
  finish({ ...input, verified: true, targetJid: `${phone}@s.whatsapp.net` });
  await expect(promise).rejects.toThrow('whatsapp-recipient-stale');
});

it('requires a saved draft and preparation before validating a frozen send', async () => {
  const db = open(':memory:');
  try {
    const context = {
      ...binding,
      region: 'US',
      helper: { verifyRecipients: vi.fn() },
      current: () => binding,
      now: () => 1,
    };
    await expect(
      validateWhatsappSend(
        db,
        {
          draftId: 'missing',
          revision: 2,
          accountId: binding.accountId,
          accountJid,
          accountGeneration: binding.accountGeneration,
          storeBinding,
          targetJid: `${phone}@s.whatsapp.net`,
          text: 'Hello',
          mentions: [],
          quote: null,
          files: [],
        },
        context,
      ),
    ).rejects.toThrow('whatsapp-send-draft-changed');
  } finally {
    db.close();
  }
});

it('reuses only one exact-account direct chat supported by verified PN/LID aliases', () => {
  const db = open(':memory:');
  try {
    const store = createPairingStore(db, 1);
    const account = activateWhatsapp(db, {
      e164: '+15555550000',
      storeId: store.store_id,
      ownJid: accountJid,
      lowerBound: 0,
      now: 1,
    });
    const lid = '441122@lid';
    db.prepare("INSERT INTO whatsapp_chats(account_id,chat_jid,kind,name) VALUES(?,?,'direct','Held')").run(
      account.id,
      lid,
    );
    const proof = {
      proofKind: 'new-number' as const,
      accountId: account.id,
      accountGeneration: account.generation,
      storeBinding: store.store_epoch,
      selectedIdentity: `+${phone}`,
      normalizedPhone: `+${phone}`,
      verifiedJid: `${phone}@s.whatsapp.net`,
      verifiedAliases: [`${phone}@s.whatsapp.net`, lid],
      draftRevision: 2,
      verifiedAt: 1,
    };
    expect(findVerifiedWhatsappDirect(db, account.id, proof)).toBe(lid);
    expect(findVerifiedWhatsappDirect(db, 'another-account', proof)).toBeNull();
    db.prepare("INSERT INTO whatsapp_chats(account_id,chat_jid,kind,name) VALUES(?,?,'direct','Duplicate')").run(
      account.id,
      `${phone}@s.whatsapp.net`,
    );
    expect(() => findVerifiedWhatsappDirect(db, account.id, proof)).toThrow('whatsapp-recipient-conflict');
  } finally {
    db.close();
  }
});
