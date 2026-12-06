import { lstat, realpath } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

/** Private binding for the exact Messages database inode currently being read. */
export async function imessageStoreIdentity(chatDbPath: string): Promise<string> {
  const path = resolve(chatDbPath);
  const root = await lstat(dirname(path));
  const file = await lstat(path);
  if (root.isSymbolicLink() || file.isSymbolicLink()) throw new Error('imessage-store-symlink');
  if (!root.isDirectory() || !file.isFile()) throw new Error('imessage-store-invalid');
  const canonical = await realpath(path);
  return `store:${canonical}:${file.dev}:${file.ino}`;
}
