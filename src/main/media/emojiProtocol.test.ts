import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../../db';
import {
  deleteSlackEmoji,
  markSlackEmojiHeld,
  reconcileSlackEmoji,
  type SlackEmojiFile,
} from '../../db/slack/slackEmoji';
import { slackHarness } from '../../db/testing/slack';
import { emojiImageUrl } from '../../shared/web/sourceEmoji';
import { FIXTURE_EMOJI } from '../../connectors/slack/testing/emojiImages';
import { createEmojiImages, emojiRequestAllowed, registerEmojiScheme } from './emojiProtocol';
import { installMediaProtocol } from './sourceMediaProtocol';

const RENDERER = 'http://localhost:5173/index.html';
const check = { rendererUrl: () => RENDERER, isBriefWindow: (c: unknown) => (c as { brief?: boolean }).brief === true };
const top = { parent: null, url: RENDERER };
const details = (over: Record<string, unknown> = {}) =>
  ({
    resourceType: 'image',
    url: emojiImageUrl('a'.repeat(32)),
    frame: top,
    webContents: { brief: true },
    ...over,
  }) as unknown as Parameters<typeof emojiRequestAllowed>[0];

describe('the brief-emoji scheme', () => {
  it('is registered as standard and secure, with no other privilege', () => {
    const registerSchemesAsPrivileged = vi.fn();
    registerEmojiScheme({ registerSchemesAsPrivileged });
    expect(registerSchemesAsPrivileged).toHaveBeenCalledWith([
      { scheme: 'brief-emoji', privileges: { standard: true, secure: true } },
    ]);
  });

  it('allows an image request from the top frame of a trusted Brief window', () => {
    expect(emojiRequestAllowed(details(), check)).toBe(true);
  });

  it.each([
    ['a child frame', { frame: { parent: top, url: RENDERER } }],
    ['the email frame', { frame: { parent: top, url: 'brief-email://frame/' } }],
    ['a generic fetch', { resourceType: 'xhr' }],
    ['a navigation', { resourceType: 'mainFrame' }],
    ['a media element', { resourceType: 'media' }],
    ['a window that is not Brief’s', { webContents: { brief: false } }],
    ['another document in a Brief window', { frame: { parent: null, url: 'https://example.test/' } }],
    ['a request with no frame', { frame: undefined }],
  ])('refuses %s', (_label, over) => {
    expect(emojiRequestAllowed(details(over), check)).toBe(false);
  });
});

describe('the renderer content policy', () => {
  const imgSrc = (file: string) => /img-src ([^;]*);/.exec(readFileSync(file, 'utf8'))?.[1]?.split(' ') ?? [];
  it('lets the main window load brief-emoji images, and the preview window none', () => {
    expect(imgSrc('src/renderer/index.html')).toContain('brief-emoji:');
    expect(imgSrc('src/renderer/preview.html')).not.toContain('brief-emoji:');
    expect(imgSrc('src/renderer/preview.html').length).toBeGreaterThan(0);
  });
});

describe('serving a saved emoji', () => {
  const PNG = Buffer.from(FIXTURE_EMOJI['chef-kiss'].base64, 'base64');
  const GIF = Buffer.from(FIXTURE_EMOJI['party-blob'].base64, 'base64');
  let dir: string, root: string, db: Db, account: string;
  const makeStill = vi.fn(async (_source: string, target: string) => {
    writeFileSync(target, PNG);
    return true;
  });
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'brief-emoji-protocol-'));
    root = join(dir, 'slack-emoji');
    db = open(':memory:');
    account = slackHarness([], db).account;
    mkdirSync(join(root, account), { recursive: true });
    makeStill.mockClear();
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  function saved(name: string, bytes: Buffer, file: Omit<SlackEmojiFile, 'relativePath'>, ext: string): string {
    const relativePath = `${account}/${name}.${ext}`;
    writeFileSync(join(root, relativePath), bytes);
    reconcileSlackEmoji(db, account, [{ name, url: `https://emoji.slack-edge.com/T/${name}/1`, alias_for: null }], 1);
    markSlackEmojiHeld(db, account, name, { ...file, relativePath }, 1);
    return (db.prepare('SELECT image_id FROM slack_emoji WHERE name=?').get(name) as { image_id: string }).image_id;
  }
  const images = () => createEmojiImages({ root, db: () => db, makeStill });
  const get = (url: string, init?: RequestInit) => images().respond(new Request(url, init));
  async function expectNotFound(response: Response): Promise<void> {
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('');
  }

  it('returns the image with its saved type, nosniff and no-store', async () => {
    const id = saved('chef-kiss', PNG, { contentType: 'image/png', animated: false }, 'png');
    const response = await get(emojiImageUrl(id));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(PNG);
  });

  it.each([
    ['an unknown id', () => emojiImageUrl('f'.repeat(32))],
    ['an id that is not 32 hex characters', () => 'brief-emoji://e/../../etc/passwd'],
    ['an upper-case id', () => emojiImageUrl('A'.repeat(32))],
    ['another host', (id: string) => `brief-emoji://x/${id}`],
    ['an added path', (id: string) => `brief-emoji://e/${id}/more`],
    ['another query', (id: string) => `brief-emoji://e/${id}?path=/etc/passwd`],
    ['a fragment', (id: string) => `brief-emoji://e/${id}#x`],
  ])('answers 404 with no body for %s', async (_label, url) => {
    const id = saved('chef-kiss', PNG, { contentType: 'image/png', animated: false }, 'png');
    await expectNotFound(await get(url(id)));
  });

  it('answers 404 for a method other than GET', async () => {
    const id = saved('chef-kiss', PNG, { contentType: 'image/png', animated: false }, 'png');
    await expectNotFound(await get(emojiImageUrl(id), { method: 'POST' }));
  });

  // Review Focus 4: a row whose file is missing or changed on disk.
  it('answers 404 when the file is missing, is now a symbolic link, or the account is deleted', async () => {
    const id = saved('chef-kiss', PNG, { contentType: 'image/png', animated: false }, 'png');
    const path = join(root, account, 'chef-kiss.png');
    rmSync(path);
    await expectNotFound(await get(emojiImageUrl(id)));
    if (process.platform === 'win32') {
      // A junction tests an escaped path without requiring the file-symlink privilege.
      const accountDir = join(root, account);
      const outside = join(dir, 'outside');
      mkdirSync(outside);
      writeFileSync(join(outside, 'chef-kiss.png'), PNG);
      rmdirSync(accountDir);
      symlinkSync(outside, accountDir, 'junction');
      await expectNotFound(await get(emojiImageUrl(id)));
      rmSync(accountDir);
      mkdirSync(accountDir);
    } else {
      const secret = join(dir, 'secret.png');
      writeFileSync(secret, PNG);
      symlinkSync(secret, path);
      await expectNotFound(await get(emojiImageUrl(id)));
      rmSync(path);
    }
    writeFileSync(path, PNG);
    expect((await get(emojiImageUrl(id))).status).toBe(200);
    deleteSlackEmoji(db, account);
    await expectNotFound(await get(emojiImageUrl(id)));
  });

  it('answers 404 while the profile database is not open', async () => {
    const id = saved('chef-kiss', PNG, { contentType: 'image/png', animated: false }, 'png');
    const closed = createEmojiImages({ root, db: () => null, makeStill });
    await expectNotFound(await closed.respond(new Request(emojiImageUrl(id))));
  });

  describe('still', () => {
    it('makes the first frame of an animated image one time and serves it as PNG', async () => {
      const id = saved('party-blob', GIF, { contentType: 'image/gif', animated: true }, 'gif');
      const serving = images();
      const [first, same] = await Promise.all([
        serving.respond(new Request(emojiImageUrl(id, true))),
        serving.respond(new Request(emojiImageUrl(id, true))),
      ]);
      expect(first.status).toBe(200);
      expect(same.status).toBe(200);
      expect(first.headers.get('content-type')).toBe('image/png');
      expect(Buffer.from(await first.arrayBuffer())).toEqual(PNG);
      expect(makeStill).toHaveBeenCalledTimes(1);
      expect(makeStill).toHaveBeenCalledWith(
        join(root, account, 'party-blob.gif'),
        join(root, account, 'party-blob.still.png'),
      );
      expect((await serving.respond(new Request(emojiImageUrl(id, true)))).status).toBe(200);
      expect(makeStill).toHaveBeenCalledTimes(1);
      // Without the query the animated image itself is served.
      expect((await get(emojiImageUrl(id))).headers.get('content-type')).toBe('image/gif');
    });

    it('serves an image that is not animated as it is', async () => {
      const id = saved('chef-kiss', PNG, { contentType: 'image/png', animated: false }, 'png');
      const response = await get(emojiImageUrl(id, true));
      expect(response.headers.get('content-type')).toBe('image/png');
      expect(makeStill).not.toHaveBeenCalled();
    });

    it('answers 404 when the still cannot be made', async () => {
      const id = saved('party-blob', GIF, { contentType: 'image/gif', animated: true }, 'gif');
      const failing = createEmojiImages({ root, db: () => db, makeStill: async () => false });
      await expectNotFound(await failing.respond(new Request(emojiImageUrl(id, true))));
      const throwing = createEmojiImages({ root, db: () => db, makeStill: () => Promise.reject(new Error('x')) });
      await expectNotFound(await throwing.respond(new Request(emojiImageUrl(id, true))));
    });
  });
});

describe('the session listener (installMediaProtocol)', () => {
  type Listener = (d: unknown, cb: (r: { cancel: boolean }) => void) => void;
  function install(withEmoji: boolean) {
    let listener: Listener = () => undefined;
    let urls: string[] = [];
    const handled: string[] = [];
    const session = {
      webRequest: {
        onBeforeRequest: (filter: { urls: string[] }, l: Listener) => {
          urls = filter.urls;
          listener = l;
        },
      },
      protocol: { handle: (scheme: string) => handled.push(scheme) },
    };
    const emoji = { respond: async () => new Response(null, { status: 404 }) };
    installMediaProtocol(
      session as never,
      { allowed: () => false } as never,
      check as never,
      undefined,
      undefined,
      withEmoji ? emoji : undefined,
    );
    const cancelled = (d: unknown): boolean => {
      let out = false;
      listener(d, (r) => {
        out = r.cancel;
      });
      return out;
    };
    return { urls, handled, cancelled };
  }

  it('serves brief-emoji to the top frame only, through the one listener', () => {
    const on = install(true);
    expect(on.urls).toContain('brief-emoji://*/*');
    expect(on.handled).toContain('brief-emoji');
    expect(on.cancelled(details())).toBe(false);
    expect(on.cancelled(details({ frame: { parent: top, url: RENDERER } }))).toBe(true);
    expect(on.cancelled(details({ resourceType: 'xhr' }))).toBe(true);
  });

  it('refuses every brief-emoji request when no emoji owner is installed', () => {
    const off = install(false);
    expect(off.handled).not.toContain('brief-emoji');
    expect(off.cancelled(details())).toBe(true);
  });
});
