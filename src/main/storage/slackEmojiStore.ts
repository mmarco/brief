/**
 * The files of saved Slack custom emoji (add-slack-custom-emoji-images, D2, D7): `<userData>/slack-emoji/<account
 * id>/<sha256 of the bytes>.<ext>`. The root is separate from `source-files/`, so no file-copy sweep, export or
 * free-space rule of the file store sees an emoji file.
 *
 * `emoji-fetch` output is untrusted bytes. A staged file is published only when it is a regular file of 1 byte to
 * 2 MiB whose leading bytes are PNG, GIF, JPEG or WebP. SVG and every other content are refused, whatever the address
 * said. A refused file is deleted. Two names with the same bytes share one file.
 */
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SlackEmojiFile } from '../../db/slack/slackEmoji';
import { sniffImageType } from '../../shared/node/imageType';
import { safeSourceFilePath } from './sourceFileSafety';

export const SLACK_EMOJI_MAX_BYTES = 2 * 1024 * 1024;
export const slackEmojiRoot = (userData: string): string => join(userData, 'slack-emoji');

/** The only types an emoji image may have, and the extension each is saved with. */
const EXTENSIONS: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/gif': 'gif',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};
const ACCOUNT_ID = /^[a-zA-Z0-9-]+$/;
/** The first-frame PNG that main makes beside an animated image (`<hash>.still.png`). */
export const slackEmojiStillPath = (relativePath: string): string => relativePath.replace(/\.[a-z]+$/, '.still.png');

/** Whether a GIF has more than one image, read from its own blocks without a decoder. */
function gifAnimated(b: Buffer): boolean {
  let at = 13;
  const flags = b[10] ?? 0;
  if (flags & 0x80) at += 3 * (1 << ((flags & 7) + 1));
  const skipBlocks = (): void => {
    for (;;) {
      const size = b[at];
      if (size === undefined) return;
      at += 1 + size;
      if (size === 0) return;
    }
  };
  let images = 0;
  while (at < b.length) {
    const kind = b[at++];
    if (kind === 0x2c) {
      if (++images > 1) return true;
      const local = b[at + 8] ?? 0;
      at += 9;
      if (local & 0x80) at += 3 * (1 << ((local & 7) + 1));
      at += 1; // LZW minimum code size
      skipBlocks();
    } else if (kind === 0x21) {
      at += 1; // extension label
      skipBlocks();
    } else return false; // the trailer, or bytes that are not a block
  }
  return false;
}
/** Whether a WebP declares animation: the VP8X chunk's animation flag. */
const webpAnimated = (b: Buffer): boolean =>
  b.subarray(12, 16).toString('latin1') === 'VP8X' && ((b[20] ?? 0) & 0x02) !== 0;

/**
 * Verify one staged file and move it into the store. Returns the saved file, or the fixed reason it was refused. The
 * staged file is gone when this returns, in every case.
 */
export async function publishSlackEmoji(
  root: string,
  accountId: string,
  stagedPath: string,
): Promise<SlackEmojiFile | { failure: 'too-large' | 'not-an-image' | 'unsafe-file' }> {
  const drop = async <T>(result: T): Promise<T> => {
    await rm(stagedPath, { force: true });
    return result;
  };
  if (!ACCOUNT_ID.test(accountId)) return drop({ failure: 'unsafe-file' as const });
  let bytes: Buffer;
  try {
    const info = await lstat(stagedPath);
    if (!info.isFile()) return await drop({ failure: 'unsafe-file' as const });
    if (info.size === 0) return await drop({ failure: 'not-an-image' as const });
    if (info.size > SLACK_EMOJI_MAX_BYTES) return await drop({ failure: 'too-large' as const });
    const file = await open(stagedPath, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const opened = await file.stat();
      if (!opened.isFile() || opened.size !== info.size || opened.ino !== info.ino)
        return await drop({ failure: 'unsafe-file' as const });
      bytes = await file.readFile();
    } finally {
      await file.close();
    }
  } catch {
    return drop({ failure: 'unsafe-file' as const });
  }
  if (bytes.length > SLACK_EMOJI_MAX_BYTES) return drop({ failure: 'too-large' as const });
  const contentType = sniffImageType(bytes);
  const ext = contentType === null ? undefined : EXTENSIONS[contentType];
  if (contentType === null || ext === undefined) return drop({ failure: 'not-an-image' as const });
  const relativePath = `${accountId}/${createHash('sha256').update(bytes).digest('hex')}.${ext}`;
  try {
    const target = await safeSourceFilePath(root, accountId, relativePath);
    await mkdir(join(root, accountId), { recursive: true, mode: 0o700 });
    const existing = await lstat(target).catch(() => null);
    if (existing && !existing.isFile()) return await drop({ failure: 'unsafe-file' as const });
    if (!existing) {
      const part = `${target}.part`;
      await rm(part, { force: true });
      await writeFile(part, bytes, { mode: 0o600, flag: 'wx' });
      await rename(part, target);
    }
  } catch {
    return drop({ failure: 'unsafe-file' as const });
  }
  return drop({
    relativePath,
    contentType,
    animated: contentType === 'image/gif' ? gifAnimated(bytes) : contentType === 'image/webp' && webpAnimated(bytes),
  });
}

/**
 * Boot's sweep: delete every file under the root that no row names (`known` holds each row's relative path). A still
 * (`<hash>.still.png`) stays while its image is known. Symbolic links and unknown directories' contents are removed
 * as files, never followed.
 */
export async function sweepSlackEmoji(root: string, known: ReadonlySet<string>): Promise<void> {
  const stills = new Set([...known].map(slackEmojiStillPath));
  const accounts = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const account of accounts) {
    const dir = join(root, account.name);
    if (!account.isDirectory()) {
      await rm(dir, { force: true });
      continue;
    }
    const files = await readdir(dir, { withFileTypes: true }).catch(() => []);
    let kept = 0;
    for (const file of files) {
      const relative = `${account.name}/${file.name}`;
      if (file.isFile() && (known.has(relative) || stills.has(relative))) kept++;
      else await rm(join(dir, file.name), { recursive: true, force: true });
    }
    if (kept === 0) await rmdir(dir).catch(() => undefined);
  }
}

/** Delete one account's emoji files (Disconnect that deletes its data, and account deletion). */
export async function removeSlackEmojiAccount(root: string, accountId: string): Promise<void> {
  if (!ACCOUNT_ID.test(accountId)) throw new Error('invalid-file-account');
  await rm(join(root, accountId), { recursive: true, force: true });
}
