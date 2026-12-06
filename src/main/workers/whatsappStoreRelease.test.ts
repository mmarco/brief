import { mkdtempSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { open } from '../../db/index';
import { createPairingStore } from '../../db/whatsapp/whatsappAccounts';
import { releaseWhatsappStore, type WhatsappStoreReleaseInput } from './whatsappStoreRelease';
import { releaseStore } from '../sources/whatsapp/pairing';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('release proof survives removal before reply and replay does not reopen the missing store', async () => {
  const root = mkdtempSync(join(tmpdir(), 'brief-whatsapp-release-'));
  roots.push(root);
  const db = open(join(root, 'brief.db'));
  const store = createPairingStore(db, 100);
  const storesRoot = join(root, 'whatsapp', 'stores');
  const storeDir = join(storesRoot, store.store_id);
  mkdirSync(storeDir, { recursive: true });
  const input = {
    storesRoot,
    storeDir,
    binaryPath: '/fixture/wacli',
    unlink: false,
    retention: 'delete' as const,
  };
  const dispose = vi.fn(async (_beforeRemove?: () => Promise<void>) => {
    await _beforeRemove?.();
    rmSync(storeDir, { recursive: true, force: true });
    throw new Error('worker-exit-before-reply');
  });
  try {
    await expect(releaseWhatsappStore(db, input, { dispose })).rejects.toThrow('worker-exit-before-reply');
    expect(existsSync(storeDir)).toBe(false);
    expect(
      db.prepare('SELECT store_epoch FROM whatsapp_store_release_proofs WHERE store_id=?').get(store.store_id),
    ).toEqual({
      store_epoch: store.store_epoch,
    });
    await expect(releaseWhatsappStore(db, input, { dispose })).resolves.toEqual({ confirmed: false });
    expect(dispose).toHaveBeenCalledTimes(1);
  } finally {
    db.close();
  }
});

test('a missing store without matching proof stays pending', async () => {
  const root = mkdtempSync(join(tmpdir(), 'brief-whatsapp-release-'));
  roots.push(root);
  const db = open(join(root, 'brief.db'));
  const store = createPairingStore(db, 100);
  const storesRoot = join(root, 'whatsapp', 'stores');
  const storeDir = join(storesRoot, store.store_id);
  try {
    await expect(
      releaseWhatsappStore(db, {
        storesRoot,
        storeDir,
        binaryPath: '/fixture/wacli',
        unlink: false,
        retention: 'keep',
      }),
    ).rejects.toThrow('whatsapp-store-release-unproven');
  } finally {
    db.close();
  }
});

test('main reuses the exact proof generation when a pending release is retried', async () => {
  const root = mkdtempSync(join(tmpdir(), 'brief-whatsapp-release-'));
  roots.push(root);
  const db = open(join(root, 'brief.db'));
  const store = createPairingStore(db, 100);
  const storesRoot = join(root, 'whatsapp', 'stores');
  const storeDir = join(storesRoot, store.store_id);
  const remote = vi.fn(async (_input: WhatsappStoreReleaseInput) => ({ confirmed: false }));
  const context = {
    accountId: 'owned-account',
    accountJid: '14155552699@s.whatsapp.net',
    accountGeneration: 9,
    storeBinding: store.store_epoch,
    storeDir,
    binaryPath: '/fixture/wacli',
    draftFileRoot: join(root, 'draft-files'),
  };
  db.prepare(
    `INSERT INTO whatsapp_store_release_proofs
     (store_id,store_epoch,account_id,account_generation,retention,mirrored_at)
     VALUES(?,?,?,?,?,?)`,
  ).run(store.store_id, store.store_epoch, context.accountId, 8, 'keep', 101);
  try {
    await releaseStore(
      { db, storesRoot, binaryPath: context.binaryPath, releaseStore: remote },
      storeDir,
      false,
      'keep',
      context,
    );
    expect(remote).toHaveBeenCalledOnce();
    expect(remote.mock.calls[0]![0].context?.accountGeneration).toBe(8);
  } finally {
    db.close();
  }
});

test('Keep refuses store removal after a failed mirror and records proof only after a successful retry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'brief-whatsapp-release-'));
  roots.push(root);
  const db = open(join(root, 'brief.db'));
  const store = createPairingStore(db, 100);
  const storesRoot = join(root, 'whatsapp', 'stores');
  const storeDir = join(storesRoot, store.store_id);
  mkdirSync(storeDir, { recursive: true });
  const input: WhatsappStoreReleaseInput = {
    storesRoot,
    storeDir,
    binaryPath: '/fixture/wacli',
    unlink: false,
    retention: 'keep',
    context: {
      accountId: 'owned-account',
      accountJid: '14155552699@s.whatsapp.net',
      accountGeneration: 9,
      storeBinding: store.store_epoch,
      storeDir,
      binaryPath: '/fixture/wacli',
      draftFileRoot: join(root, 'draft-files'),
    },
  };
  const events: string[] = [];
  const mirror = vi.fn(async () => {
    events.push('mirror');
    throw new Error('owned-mirror-failed');
  });
  const dispose = async (beforeRemove?: () => Promise<void>) => {
    await beforeRemove?.();
    expect(
      db.prepare('SELECT retention FROM whatsapp_store_release_proofs WHERE store_id=?').pluck().get(store.store_id),
    ).toBe('keep');
    events.push('remove');
    rmSync(storeDir, { recursive: true, force: true });
    return true;
  };
  try {
    await expect(releaseWhatsappStore(db, input, { mirror, dispose })).rejects.toThrow('owned-mirror-failed');
    expect(events).toEqual(['mirror']);
    expect(existsSync(storeDir)).toBe(true);
    expect(db.prepare('SELECT count(*) FROM whatsapp_store_release_proofs').pluck().get()).toBe(0);
    const retried = await releaseWhatsappStore(db, input, {
      mirror: async () => {
        events.push('mirror-success');
      },
      dispose,
    });
    expect(retried.confirmed).toBe(true);
    expect(events).toEqual(['mirror', 'mirror-success', 'remove']);
    expect(existsSync(storeDir)).toBe(false);
  } finally {
    db.close();
  }
});
