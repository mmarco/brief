import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FIXTURE_EMOJI } from '../../connectors/slack/testing/emojiImages';
import {
  SLACK_EMOJI_MAX_BYTES,
  publishSlackEmoji,
  removeSlackEmojiAccount,
  slackEmojiRoot,
  sweepSlackEmoji,
} from './slackEmojiStore';

const ACCOUNT = 'a1b2c3d4-0000-4000-8000-000000000001';
let dir: string, root: string, staging: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-slack-emoji-'));
  root = slackEmojiRoot(dir);
  staging = join(dir, 'staging');
  mkdirSync(staging);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

let n = 0;
function staged(bytes: Buffer): string {
  const path = join(staging, `file-${n++}`);
  writeFileSync(path, bytes);
  return path;
}
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const solid = (r: number) =>
  sharp({ create: { width: 8, height: 8, channels: 4, background: { r, g: 90, b: 60, alpha: 1 } } });
const GIF2 = Buffer.from(FIXTURE_EMOJI['party-blob'].base64, 'base64');

describe('publishSlackEmoji', () => {
  it.each([
    ['PNG', () => solid(1).png().toBuffer(), 'image/png', 'png'],
    ['JPEG', () => solid(2).jpeg().toBuffer(), 'image/jpeg', 'jpg'],
    ['WebP', () => solid(3).webp().toBuffer(), 'image/webp', 'webp'],
    ['a 1-frame GIF', () => solid(4).gif().toBuffer(), 'image/gif', 'gif'],
  ])('publishes %s under the account by the hash of its bytes, not animated', async (_l, make, contentType, ext) => {
    const bytes = await make();
    const path = staged(bytes);
    const relativePath = `${ACCOUNT}/${sha(bytes)}.${ext}`;
    await expect(publishSlackEmoji(root, ACCOUNT, path)).resolves.toEqual({
      relativePath,
      contentType,
      animated: false,
    });
    expect(existsSync(join(root, relativePath))).toBe(true);
    expect(existsSync(path)).toBe(false);
  });

  it('records a 2-frame GIF and an animated WebP as animated', async () => {
    await expect(publishSlackEmoji(root, ACCOUNT, staged(GIF2))).resolves.toMatchObject({
      contentType: 'image/gif',
      animated: true,
    });
    const webp = await sharp(GIF2, { animated: true }).webp().toBuffer();
    await expect(publishSlackEmoji(root, ACCOUNT, staged(webp))).resolves.toMatchObject({
      contentType: 'image/webp',
      animated: true,
    });
  });

  it('gives two names with the same bytes one file', async () => {
    const bytes = await solid(5).png().toBuffer();
    const first = await publishSlackEmoji(root, ACCOUNT, staged(bytes));
    const second = await publishSlackEmoji(root, ACCOUNT, staged(bytes));
    expect(second).toEqual(first);
    expect(readdirSync(join(root, ACCOUNT))).toHaveLength(1);
    expect(readdirSync(staging)).toEqual([]);
  });

  it.each([
    ['an SVG document', Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><script/></svg>')],
    ['an HTML page', Buffer.from('<!doctype html><html><body>sign in</body></html>')],
    ['an empty file', Buffer.alloc(0)],
    ['a BMP image', Buffer.concat([Buffer.from([0x42, 0x4d]), Buffer.alloc(64)])],
  ])('refuses %s as not an image and deletes it', async (_label, bytes) => {
    const path = staged(bytes);
    await expect(publishSlackEmoji(root, ACCOUNT, path)).resolves.toEqual({ failure: 'not-an-image' });
    expect(existsSync(path)).toBe(false);
    expect(existsSync(join(root, ACCOUNT))).toBe(false);
  });

  it('refuses 2 MiB + 1 byte as too large and deletes it', async () => {
    const png = await solid(6).png().toBuffer();
    const path = staged(Buffer.concat([png, Buffer.alloc(SLACK_EMOJI_MAX_BYTES + 1 - png.length)]));
    await expect(publishSlackEmoji(root, ACCOUNT, path)).resolves.toEqual({ failure: 'too-large' });
    expect(existsSync(path)).toBe(false);
  });

  it('refuses a symbolic link and never reads its target', async () => {
    const outside = join(dir, 'outside');
    mkdirSync(outside);
    const secret = join(outside, 'secret.png');
    writeFileSync(secret, await solid(7).png().toBuffer());
    const link = join(staging, 'link');
    if (process.platform === 'win32') symlinkSync(outside, link, 'junction');
    else symlinkSync(secret, link);
    await expect(publishSlackEmoji(root, ACCOUNT, link)).resolves.toEqual({ failure: 'unsafe-file' });
    expect(existsSync(link)).toBe(false);
    expect(existsSync(secret)).toBe(true);
    expect(existsSync(join(root, ACCOUNT))).toBe(false);
  });

  it('refuses an account id that is not a plain id', async () => {
    const path = staged(await solid(8).png().toBuffer());
    await expect(publishSlackEmoji(root, '../escape', path)).resolves.toEqual({ failure: 'unsafe-file' });
    expect(existsSync(join(dir, 'escape'))).toBe(false);
  });
});

describe('sweep and removal', () => {
  it('deletes a file no row names, and keeps a still beside a known file', async () => {
    const kept = await publishSlackEmoji(root, ACCOUNT, staged(GIF2));
    const orphan = await publishSlackEmoji(root, ACCOUNT, staged(await solid(9).png().toBuffer()));
    if ('failure' in kept || 'failure' in orphan) throw new Error('fixture');
    const still = kept.relativePath.replace(/\.gif$/, '.still.png');
    const orphanStill = orphan.relativePath.replace(/\.png$/, '.still.png');
    writeFileSync(join(root, still), 'x');
    writeFileSync(join(root, orphanStill), 'x');
    writeFileSync(join(root, ACCOUNT, 'leftover.part'), 'x');
    await sweepSlackEmoji(root, new Set([kept.relativePath]));
    expect(readdirSync(join(root, ACCOUNT)).sort()).toEqual(
      [kept.relativePath, still].map((p) => p.split('/')[1]).sort(),
    );
  });

  it('sweeping a root that does not exist does nothing', async () => {
    await expect(sweepSlackEmoji(join(dir, 'none'), new Set())).resolves.toBeUndefined();
  });

  it("removes only that account's directory", async () => {
    const other = 'a1b2c3d4-0000-4000-8000-000000000002';
    await publishSlackEmoji(root, ACCOUNT, staged(GIF2));
    await publishSlackEmoji(root, other, staged(GIF2));
    await removeSlackEmojiAccount(root, ACCOUNT);
    expect(readdirSync(root)).toEqual([other]);
    await expect(removeSlackEmojiAccount(root, '../' + other)).rejects.toThrow();
    expect(readdirSync(root)).toEqual([other]);
  });
});
