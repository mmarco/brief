import { mkdtemp, mkdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { rm } from 'node:fs/promises';
import { imessageStoreIdentity } from './imessageStoreIdentity';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it('binds one real store inode and refuses a symlinked database', async () => {
  const root = await mkdtemp(join(tmpdir(), 'imessage-identity-'));
  roots.push(root);
  await mkdir(join(root, 'Messages'));
  const db = join(root, 'Messages', 'chat.db');
  await writeFile(db, 'fixture');
  const first = await imessageStoreIdentity(db);
  expect(first).toMatch(/^store:/);
  expect(await imessageStoreIdentity(db)).toBe(first);
  await symlink(
    process.platform === 'win32' ? join(root, 'Messages') : db,
    join(root, 'linked.db'),
    process.platform === 'win32' ? 'junction' : 'file',
  );
  await expect(imessageStoreIdentity(join(root, 'linked.db'))).rejects.toThrow('imessage-store-symlink');
});
