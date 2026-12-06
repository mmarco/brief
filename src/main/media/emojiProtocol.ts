/**
 * The `brief-emoji:` transport (add-slack-custom-emoji-images D4, D6): saved custom emoji images, to the top frame of
 * a trusted Brief window, as images only. The address is `brief-emoji://e/<image id>`; the id is 32 random hex
 * characters that name no file, no emoji and no workspace. There is no per-record grant: an emoji belongs to the
 * workspace and repeats across thousands of records, and access ends when the account's rows are deleted.
 *
 * Composed into the default session's one `onBeforeRequest` listener (installMediaProtocol), as the other image
 * schemes are. Anything this owner does not serve is a 404 with no body.
 */
import type { OnBeforeRequestListenerDetails, Protocol } from 'electron';
import { lstat } from 'node:fs/promises';
import type { Db } from '../../db/index';
import { slackEmojiImage } from '../../db/slack/slackEmoji';
import { EMOJI_IMAGE_ID, EMOJI_SCHEME } from '../../shared/web/sourceEmoji';
import { isTrustedSender, type SenderCheck } from '../ipc/registry';
import { SLACK_EMOJI_MAX_BYTES, slackEmojiStillPath } from '../storage/slackEmojiStore';
import { openSourceFile, safeSourceFilePath } from '../storage/sourceFileSafety';

export function registerEmojiScheme(protocol: Pick<Protocol, 'registerSchemesAsPrivileged'>): void {
  protocol.registerSchemesAsPrivileged([{ scheme: EMOJI_SCHEME, privileges: { standard: true, secure: true } }]);
}

type RequestDetails = Pick<OnBeforeRequestListenerDetails, 'frame' | 'webContents' | 'url' | 'resourceType'>;

/**
 * An image request from the top frame of a trusted Brief window. A child frame (the email frame included), a fetch,
 * a navigation and any other window are refused: `isTrustedSender` accepts only the top frame of Brief's own
 * renderer document.
 */
export function emojiRequestAllowed(details: RequestDetails, check: SenderCheck): boolean {
  const { frame, webContents } = details;
  try {
    return (
      details.resourceType === 'image' &&
      !!frame &&
      !!webContents &&
      isTrustedSender({ sender: webContents, senderFrame: frame }, check)
    );
  } catch {
    return false;
  }
}

export interface EmojiImages {
  respond(request: Request): Promise<Response>;
}

/** A first-frame PNG can be larger than its source image; it is still bounded. */
const STILL_MAX_BYTES = 8 * 1024 * 1024;
const notFound = (): Response => new Response(null, { status: 404 });

/** The image id and whether the still was asked for, or null for any address that is not exactly this owner's. */
function parse(raw: string): { id: string; still: boolean } | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const id = url.pathname.slice(1);
  if (
    url.protocol !== `${EMOJI_SCHEME}:` ||
    url.host !== 'e' ||
    url.username !== '' ||
    url.password !== '' ||
    url.hash !== '' ||
    raw.includes('#') ||
    !EMOJI_IMAGE_ID.test(id) ||
    (url.search !== '' && url.search !== '?still=1')
  )
    return null;
  return { id, still: url.search === '?still=1' };
}

export function createEmojiImages(deps: {
  /** `<userData>/slack-emoji`. */
  root: string;
  db(): Db | null;
  /** Write the first frame of `source` as a PNG at `target`; false when it cannot. */
  makeStill(source: string, target: string): Promise<boolean>;
}): EmojiImages {
  /** One conversion per still at a time: a second request for it waits for the first. */
  const making = new Map<string, Promise<Buffer>>();

  async function read(relativePath: string, limit: number): Promise<Buffer> {
    const account = relativePath.slice(0, relativePath.indexOf('/'));
    const path = await safeSourceFilePath(deps.root, account, relativePath);
    const info = await lstat(path);
    if (!info.isFile() || info.size === 0 || info.size > limit) throw new Error('emoji-file-refused');
    const { file } = await openSourceFile(deps.root, account, relativePath, { size: info.size });
    try {
      return await file.readFile();
    } finally {
      await file.close();
    }
  }

  async function makeStill(relativePath: string, target: string): Promise<Buffer> {
    try {
      return await read(target, STILL_MAX_BYTES);
    } catch {
      /* not made yet */
    }
    const account = relativePath.slice(0, relativePath.indexOf('/'));
    const source = await safeSourceFilePath(deps.root, account, relativePath);
    const output = await safeSourceFilePath(deps.root, account, target);
    if (!(await deps.makeStill(source, output))) throw new Error('emoji-still-unavailable');
    return read(target, STILL_MAX_BYTES);
  }

  function still(relativePath: string): Promise<Buffer> {
    const target = slackEmojiStillPath(relativePath);
    let run = making.get(target);
    if (!run) {
      run = makeStill(relativePath, target).finally(() => making.delete(target));
      making.set(target, run);
    }
    return run;
  }

  return {
    async respond(request) {
      try {
        const parsed = parse(request.url);
        const db = deps.db();
        if (!parsed || !db || (request.method !== 'GET' && request.method !== 'HEAD')) return notFound();
        const image = slackEmojiImage(db, parsed.id);
        if (!image) return notFound();
        const asStill = parsed.still && image.animated;
        const bytes = asStill ? await still(image.relativePath) : await read(image.relativePath, SLACK_EMOJI_MAX_BYTES);
        return new Response(request.method === 'HEAD' ? null : new Uint8Array(bytes), {
          status: 200,
          headers: {
            'Content-Type': asStill ? 'image/png' : image.contentType,
            'Content-Length': String(bytes.length),
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'no-store',
          },
        });
      } catch {
        return notFound();
      }
    },
  };
}
