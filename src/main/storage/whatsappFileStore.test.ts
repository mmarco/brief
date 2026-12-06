import { afterEach, beforeEach, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanupWhatsappFiles, storeMediaFile } from './whatsappFileStore';
import { open } from '../../db/index';
import { seedRecord } from '../../db/rag/testing';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wa-media-'));
  mkdirSync(join(dir, 'store', 'media', 'chat', 'msg'), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('sweeps only owned transfer directories and preserves readable .staging files', async () => {
  const db = open(join(dir, 'db'));
  try {
    const record = seedRecord(db, 'whatsapp', 'staging-sweep'),
      root = join(dir, 'files'),
      account = join(root, record.account_id);
    mkdirSync(account, { recursive: true });
    const uuid = '12345678-1234-1234-1234-123456789abc';
    const transfers = ['.brief-transfer-' + uuid + '.tmp.staging', 'a'.repeat(64) + '-' + uuid + '.tmp.staging'];
    for (const name of transfers) {
      mkdirSync(join(account, name));
      writeFileSync(join(account, name, 'partial'), 'partial');
    }
    writeFileSync(join(account, 'report.staging'), 'verified private bytes');
    mkdirSync(join(account, 'unrelated.staging'));
    writeFileSync(join(account, 'unrelated.staging', 'keep'), 'keep');
    const outside = join(dir, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'keep'), 'outside');
    const linked = '.brief-transfer-87654321-1234-1234-1234-123456789abc.tmp.staging';
    symlinkSync(outside, join(account, linked), process.platform === 'win32' ? 'junction' : 'dir');
    await cleanupWhatsappFiles(db, root, record.account_id);
    expect(readFileSync(join(account, 'report.staging'), 'utf8')).toBe('verified private bytes');
    expect(readFileSync(join(account, 'unrelated.staging', 'keep'), 'utf8')).toBe('keep');
    expect(readFileSync(join(outside, 'keep'), 'utf8')).toBe('outside');
    expect(existsSync(join(account, linked))).toBe(true);
    for (const name of transfers) expect(existsSync(join(account, name))).toBe(false);
  } finally {
    db.close();
  }
});

it("takes a phone re-upload only from a regular file inside the store's media folder, never through a symlink", async () => {
  const store = join(dir, 'store');
  const good = join(store, 'media', 'chat', 'msg', 'photo.jpg');
  writeFileSync(good, 'x');
  expect(await storeMediaFile(store, good)).toBe(good);
  writeFileSync(join(dir, 'outside.txt'), 'secret');
  await expect(storeMediaFile(store, join(dir, 'outside.txt'))).rejects.toThrow('unsafe-helper-path');
  await expect(storeMediaFile(store, join(store, 'media', '..', 'session.db'))).rejects.toThrow('unsafe-helper-path');
  symlinkSync(dir, join(store, 'media', 'dirlink'), process.platform === 'win32' ? 'junction' : 'dir');
  await expect(storeMediaFile(store, join(store, 'media', 'dirlink', 'outside.txt'))).rejects.toThrow(
    'unsafe-helper-path',
  );
  await expect(storeMediaFile(store, join(store, 'media', 'chat', 'msg'))).rejects.toThrow('unsafe-helper-path');
});

it('refuses a store whose media folder is itself a symlink, even to a path that looks inside', async () => {
  const store = join(dir, 'linked');
  mkdirSync(join(dir, 'elsewhere', 'chat'), { recursive: true });
  writeFileSync(join(dir, 'elsewhere', 'chat', 'x.jpg'), 'secret');
  mkdirSync(store);
  symlinkSync(join(dir, 'elsewhere'), join(store, 'media'), process.platform === 'win32' ? 'junction' : 'dir');
  await expect(storeMediaFile(store, join(store, 'media', 'chat', 'x.jpg'))).rejects.toThrow('unsafe-helper-path');
});

it('refuses a file symlink when the host permits creating it', async (context) => {
  const store = join(dir, 'store'),
    target = join(dir, 'outside.txt'),
    link = join(store, 'media', 'chat', 'msg', 'link.jpg');
  writeFileSync(target, 'secret');
  try {
    symlinkSync(target, link);
  } catch (error) {
    if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') {
      console.info(
        'Windows file symlink privilege unavailable; actual directory junction and containment cases still run',
      );
      context.skip();
      return;
    }
    throw error;
  }
  await expect(storeMediaFile(store, link)).rejects.toThrow('unsafe-helper-path');
});
