import { expect, it } from 'vitest';
import { open } from '../../db';
import { activateWhatsapp, whatsappStoreFor } from '../../db/whatsapp/whatsappAccounts';
import { createWhatsappSendIpc } from './whatsappSend';
import { createWhatsappPendingDraft, saveWhatsappPendingDraft } from '../../db/whatsapp/whatsappPreparedDraft';
import { CHAT_CAPABILITIES } from '../../shared/web/chat';
import { setSourceEnabled } from '../../db/source/sourceAccounts';
import { whatsappSendContext } from './whatsappSendContext';
import { removeDraftFile, stageDraftFileIntents } from '../../db/chat/chatDraftFiles';
import { getWhatsappPreparation } from '../../db/whatsapp/whatsappSendPreparationStore';

it('uses the enabled production action but refuses a disabled account before dispatch', async () => {
  expect(CHAT_CAPABILITIES.whatsapp.sending).toBe(true);
  const db = open(':memory:');
  try {
    const account = activateWhatsapp(db, {
      e164: '+14155552699',
      rebind: true,
      ownJid: '14155552699@s.whatsapp.net',
      lowerBound: 0,
      now: 1,
    });
    const store = whatsappStoreFor(db, account.id)!;
    const binding = { accountId: account.id, accountGeneration: account.generation, storeBinding: store.epoch };
    const draft = createWhatsappPendingDraft(
      db,
      {
        proofKind: 'new-number',
        ...binding,
        selectedIdentity: '+14155550101',
        normalizedPhone: '+14155550101',
        verifiedJid: '14155550101@s.whatsapp.net',
        verifiedAliases: ['14155550101@s.whatsapp.net'],
        draftRevision: 1,
        verifiedAt: 2,
      },
      binding,
      2,
    );
    setSourceEnabled(db, account.id, false);
    let dispatched = 0;
    const unavailable = () => {
      dispatched++;
      throw new Error('provider-touched');
    };
    const handlers = createWhatsappSendIpc({
      db: () => db,
      reader: unavailable,
      backfill: unavailable,
      context: whatsappSendContext,
      region: unavailable,
      send: unavailable as never,
    });
    await expect(
      handlers.whatsappSendAction(null as never, {
        action: 'accept',
        draftId: draft.id,
        revision: draft.revision,
        requestId: 'accept',
      }),
    ).rejects.toThrow('whatsapp-send-account-unavailable');
    expect(dispatched).toBe(0);
    expect((db.prepare('SELECT count(*) n FROM whatsapp_send_batches').get() as { n: number }).n).toBe(0);
  } finally {
    db.close();
  }
});

it('inspects verified file facts, expires and evicts previews without provider authority', async () => {
  const db = open(':memory:');
  try {
    const account = activateWhatsapp(db, {
      e164: '+14155552699',
      rebind: true,
      ownJid: '14155552699@s.whatsapp.net',
      lowerBound: 0,
      now: 1,
    });
    const store = whatsappStoreFor(db, account.id)!;
    const binding = { accountId: account.id, accountGeneration: account.generation, storeBinding: store.epoch };
    const draft = createWhatsappPendingDraft(
      db,
      {
        proofKind: 'new-number',
        ...binding,
        selectedIdentity: '+14155550101',
        normalizedPhone: '+14155550101',
        verifiedJid: '14155550101@s.whatsapp.net',
        verifiedAliases: ['14155550101@s.whatsapp.net'],
        draftRevision: 1,
        verifiedAt: 2,
      },
      binding,
      2,
    );
    const saved = saveWhatsappPendingDraft(
      db,
      { draftId: draft.id, revision: draft.revision, body: 'File' },
      binding,
      3,
    );
    const file = stageDraftFileIntents(db, draft.id, [{ filename: 'portrait.jpg', bytes: 3 }], 4)[0]!;
    db.prepare("UPDATE chat_draft_files SET state='ready',digest=? WHERE id=?").run('a'.repeat(64), file.id);
    const revision = saved.revision + 1;
    let digest = 'a'.repeat(64);
    let now = 5;
    let inspections = 0;
    let providerCalls = 0;
    const handlers = createWhatsappSendIpc({
      db: () => db,
      reader: () => null as never,
      backfill: () =>
        ({
          chatDraftFiles: async () => {
            inspections += 1;
            return {
              file: {
                id: file.id,
                sha256: digest,
                bytes: 3,
                filename: file.filename,
                mime: 'application/octet-stream',
                presentation: 'document',
              },
            };
          },
          whatsappRecipientCheck: () => {
            providerCalls += 1;
            throw new Error('unexpected-provider-call');
          },
          whatsappSend: () => {
            providerCalls += 1;
            throw new Error('unexpected-provider-call');
          },
        }) as never,
      context: () => ({
        ...binding,
        accountJid: '14155552699@s.whatsapp.net',
        storeDir: '/unused',
        binaryPath: '/unused',
        draftFileRoot: '/unused',
      }),
      region: () => 'US',
      send: (() => {}) as never,
      now: () => now,
    });
    const [preview, duplicate] = await Promise.all([
      handlers.whatsappSendAction(null as never, { action: 'preview', draftId: draft.id, revision }),
      handlers.whatsappSendAction(null as never, { action: 'preview', draftId: draft.id, revision }),
    ]);
    expect(duplicate).toEqual(preview);
    expect(preview).toMatchObject({
      state: 'preview',
      files: [{ id: file.id, presentation: 'document', documentFallback: true }],
    });
    expect(inspections).toBe(1);
    expect(providerCalls).toBe(0);
    expect((db.prepare('SELECT count(*) n FROM whatsapp_send_batches').get() as { n: number }).n).toBe(0);
    expect(getWhatsappPreparation(db, draft.id, revision)?.recipientProofs[0]?.draftRevision).toBe(revision);
    if (preview.state !== 'preview') throw new Error('missing-preview');
    digest = 'b'.repeat(64);
    db.prepare('UPDATE chat_draft_files SET digest=? WHERE id=?').run(digest, file.id);
    await expect(
      handlers.whatsappSendAction(null as never, {
        action: 'accept',
        draftId: draft.id,
        revision,
        requestId: 'send',
        previewId: preview.previewId,
      }),
    ).rejects.toThrow('whatsapp-send-preview-stale');
    expect(inspections).toBe(2);
    expect(providerCalls).toBe(0);
    expect((db.prepare('SELECT count(*) n FROM whatsapp_send_batches').get() as { n: number }).n).toBe(0);
    const expiring = await handlers.whatsappSendAction(null as never, {
      action: 'preview',
      draftId: draft.id,
      revision,
    });
    if (expiring.state !== 'preview') throw new Error('missing-preview');
    now += 10 * 60_000 + 1;
    await expect(
      handlers.whatsappSendAction(null as never, {
        action: 'accept',
        draftId: draft.id,
        revision,
        requestId: 'expired',
        previewId: expiring.previewId,
      }),
    ).rejects.toThrow('whatsapp-send-preview-stale');
    const fresh = await handlers.whatsappSendAction(null as never, { action: 'preview', draftId: draft.id, revision });
    if (fresh.state !== 'preview') throw new Error('missing-fresh-preview');
    expect(fresh.previewId).not.toBe(expiring.previewId);
    for (let index = 0; index < 100; index += 1)
      await handlers.whatsappSendAction(null as never, { action: 'preview', draftId: draft.id, revision });
    await expect(
      handlers.whatsappSendAction(null as never, {
        action: 'accept',
        draftId: draft.id,
        revision,
        requestId: 'evicted',
        previewId: fresh.previewId,
      }),
    ).rejects.toThrow('whatsapp-send-preview-stale');
    const renewed = await handlers.whatsappSendAction(null as never, {
      action: 'preview',
      draftId: draft.id,
      revision,
    });
    expect(renewed.state).toBe('preview');
    if (renewed.state === 'preview') expect(renewed.previewId).not.toBe(fresh.previewId);
    expect(providerCalls).toBe(0);
    expect((db.prepare('SELECT count(*) n FROM whatsapp_send_batches').get() as { n: number }).n).toBe(0);
    removeDraftFile(db, file.id, 6);
    expect(getWhatsappPreparation(db, draft.id, revision + 1)?.recipientProofs[0]?.draftRevision).toBe(revision + 1);
  } finally {
    db.close();
  }
});

it('rejects a private status result that completes after account Delete begins', async () => {
  const db = open(':memory:');
  try {
    const account = activateWhatsapp(db, {
      e164: '+14155552699',
      rebind: true,
      ownJid: '14155552699@s.whatsapp.net',
      lowerBound: 0,
      now: 1,
    });
    let finish!: (value: unknown) => void;
    const held = new Promise<unknown>((resolve) => {
      finish = resolve;
    });
    const handlers = createWhatsappSendIpc({
      db: () => db,
      reader: () => ({ read: () => held }) as never,
      backfill: () => null as never,
      context: whatsappSendContext,
      region: () => 'US',
      send: (() => {}) as never,
    });
    const pending = handlers.whatsappBatches(null as never, { accountId: account.id, limit: 50 });
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(account.id);
    finish({ rows: [{ id: 'pre-delete' }], nextCursor: null });
    await expect(pending).rejects.toThrow('whatsapp-send-account-unavailable');
  } finally {
    db.close();
  }
});

it('refuses a late new-number proof after account generation changes without creating a draft', async () => {
  const db = open(':memory:');
  try {
    const account = activateWhatsapp(db, {
      e164: '+14155552699',
      rebind: true,
      ownJid: '14155552699@s.whatsapp.net',
      lowerBound: 0,
      now: 1,
    });
    const store = whatsappStoreFor(db, account.id)!;
    let generation = account.generation;
    let finish!: (value: unknown) => void;
    const response = new Promise<unknown>((resolve) => {
      finish = resolve;
    });
    const handlers = createWhatsappSendIpc({
      db: () => db,
      reader: () => null as never,
      backfill: () => ({ whatsappRecipientCheck: () => response }) as never,
      context: () => ({
        accountId: account.id,
        accountJid: '14155552699@s.whatsapp.net',
        accountGeneration: generation,
        storeBinding: store.epoch,
        storeDir: '/unused',
        binaryPath: '/unused',
        draftFileRoot: '/unused',
      }),
      region: () => 'US',
      send: (() => {}) as never,
      now: () => 2,
    });
    const pending = handlers.whatsappStartDraft(null as never, {
      mode: 'phone',
      accountId: account.id,
      phone: '+14155550101',
      selectedIdentity: '+14155550101',
    });
    generation += 1;
    finish({
      protocolVersion: 1,
      accountJid: '14155552699@s.whatsapp.net',
      storeBinding: store.epoch,
      phone: '14155550101',
      verified: true,
      targetJid: '14155550101@s.whatsapp.net',
      phoneJid: '14155550101@s.whatsapp.net',
    });
    await expect(pending).rejects.toThrow('whatsapp-recipient-stale');
    expect((db.prepare('SELECT count(*) n FROM chat_drafts').get() as { n: number }).n).toBe(0);
  } finally {
    db.close();
  }
});

it('uses the current saved draft at preaccept and rejects an edit made during recipient recheck', async () => {
  const previous = CHAT_CAPABILITIES.whatsapp.sending;
  (CHAT_CAPABILITIES.whatsapp as { sending: boolean }).sending = true;
  const db = open(':memory:');
  try {
    const account = activateWhatsapp(db, {
      e164: '+14155552699',
      rebind: true,
      ownJid: '14155552699@s.whatsapp.net',
      lowerBound: 0,
      now: 1,
    });
    const store = whatsappStoreFor(db, account.id)!;
    const binding = { accountId: account.id, accountGeneration: account.generation, storeBinding: store.epoch };
    const draft = createWhatsappPendingDraft(
      db,
      {
        proofKind: 'new-number',
        ...binding,
        selectedIdentity: '+14155550101',
        normalizedPhone: '+14155550101',
        verifiedJid: '14155550101@s.whatsapp.net',
        verifiedAliases: ['14155550101@s.whatsapp.net'],
        draftRevision: 1,
        verifiedAt: 2,
      },
      binding,
      2,
    );
    const saved = saveWhatsappPendingDraft(db, { draftId: draft.id, revision: 1, body: 'Original' }, binding, 3);
    let finish!: (value: unknown) => void;
    const response = new Promise<unknown>((resolve) => {
      finish = resolve;
    });
    let started!: () => void;
    const called = new Promise<void>((resolve) => {
      started = resolve;
    });
    const handlers = createWhatsappSendIpc({
      db: () => db,
      reader: () => null as never,
      backfill: () =>
        ({
          whatsappRecipientCheck: () => {
            started();
            return response;
          },
        }) as never,
      context: () => ({
        ...binding,
        accountJid: '14155552699@s.whatsapp.net',
        storeDir: '/unused',
        binaryPath: '/unused',
        draftFileRoot: '/unused',
      }),
      region: () => 'US',
      send: (() => {}) as never,
      now: () => 4,
    });
    const pending = handlers.whatsappSendAction(null as never, {
      action: 'accept',
      draftId: draft.id,
      revision: saved.revision,
      requestId: 'click',
    });
    await called;
    saveWhatsappPendingDraft(db, { draftId: draft.id, revision: saved.revision, body: 'Newer text' }, binding, 5);
    finish({
      protocolVersion: 1,
      accountJid: '14155552699@s.whatsapp.net',
      storeBinding: store.epoch,
      phone: '14155550101',
      verified: true,
      targetJid: '14155550101@s.whatsapp.net',
      phoneJid: '14155550101@s.whatsapp.net',
    });
    await expect(pending).rejects.toThrow('whatsapp-recipient-stale');
    expect((db.prepare('SELECT count(*) n FROM whatsapp_send_batches').get() as { n: number }).n).toBe(0);
  } finally {
    db.close();
    (CHAT_CAPABILITIES.whatsapp as { sending: boolean }).sending = previous;
  }
});

it('prepares no WhatsApp group: a held draft with 2 recipients is refused before any provider call (D18)', async () => {
  const db = open(':memory:');
  try {
    const account = activateWhatsapp(db, {
      e164: '+14155552699',
      rebind: true,
      ownJid: '14155552699@s.whatsapp.net',
      lowerBound: 0,
      now: 1,
    });
    const store = whatsappStoreFor(db, account.id)!;
    const binding = { accountId: account.id, accountGeneration: account.generation, storeBinding: store.epoch };
    const draft = createWhatsappPendingDraft(
      db,
      {
        proofKind: 'new-number',
        ...binding,
        selectedIdentity: '+14155550101',
        normalizedPhone: '+14155550101',
        verifiedJid: '14155550101@s.whatsapp.net',
        verifiedAliases: ['14155550101@s.whatsapp.net'],
        draftRevision: 1,
        verifiedAt: 2,
      },
      binding,
      2,
    );
    let touched = 0;
    const untouched = () => {
      touched++;
      throw new Error('provider-touched');
    };
    const handlers = createWhatsappSendIpc({
      db: () => db,
      reader: untouched,
      backfill: untouched,
      context: () => ({
        accountId: account.id,
        accountJid: '14155552699@s.whatsapp.net',
        accountGeneration: account.generation,
        storeBinding: store.epoch,
        storeDir: '/unused',
        draftFileRoot: '/unused',
        browser: {
          endpoint: 'ws://127.0.0.1:1/unused',
          account: { provider: 'whatsapp', accountKey: '+14155552699' },
          origins: {} as never,
        },
      }),
      region: () => 'US',
      send: (() => {}) as never,
      now: () => 3,
    });
    const drafts = (db.prepare('SELECT count(*) n FROM chat_drafts').get() as { n: number }).n;
    await expect(
      handlers.whatsappStartDraft(null as never, {
        mode: 'selected',
        accountId: account.id,
        recipients: [{}, {}] as never,
      }),
    ).rejects.toThrow('whatsapp-direct-recipient-required');
    await expect(
      handlers.whatsappSendAction(
        null as never,
        {
          action: 'create-group',
          draftId: draft.id,
          revision: draft.revision,
          requestId: 'create',
        } as never,
      ),
    ).rejects.toThrow();
    expect(touched).toBe(0);
    expect((db.prepare('SELECT count(*) n FROM chat_drafts').get() as { n: number }).n).toBe(drafts);
    expect((db.prepare('SELECT count(*) n FROM whatsapp_send_batches').get() as { n: number }).n).toBe(0);
  } finally {
    db.close();
  }
});
