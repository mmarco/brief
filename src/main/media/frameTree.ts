/**
 * Which child frames Brief's window may hold while its decoder capabilities are active (native-email-rendering D5).
 *
 * Brief embeds one kind of frame: the original email view's script-free `srcdoc` frame. Each one carries a frame name
 * main issued with its email's image grant (`allowEmailFrame`), unguessable to anything that did not receive the grant.
 * A child frame counts as an email frame only when it is a direct child, carries a live name for its window, loads only
 * its `srcdoc` (its URL is '' or `about:blank` until the document commits, as Electron 44 reports, then
 * `about:srcdoc`), and holds no frame inside it. Its own CSP refuses `brief-media:` and `brief-drive-preview:`.
 *
 * Any other child frame refuses every decoder request while requester attribution could be ambiguous (Electron 44 may
 * attribute an `about:blank` child's resource to its parent loader). Missing identity fails closed.
 */
import type { WebContents } from 'electron';

export const EMAIL_FRAME_URL = 'about:srcdoc';
/** The email frame's URL from its creation until its `srcdoc` document commits. */
const EMAIL_FRAME_LOADING_URLS: ReadonlySet<string> = new Set(['', 'about:blank']);

/** Live email frame names, by window. */
const emailFrames = new Map<number, Set<string>>();

export function allowEmailFrame(window: number, name: string): void {
  let names = emailFrames.get(window);
  if (!names) emailFrames.set(window, (names = new Set()));
  names.add(name);
}
export function forgetEmailFrame(window: number, name: string): void {
  const names = emailFrames.get(window);
  names?.delete(name);
  if (names?.size === 0) emailFrames.delete(window);
}
export function forgetEmailFrames(window: number): void {
  emailFrames.delete(window);
}
/** Whether `name` is a live email frame name of this window (a frame being created has no URL to check yet). */
export const isEmailFrameName = (window: number, name: string | undefined): boolean =>
  !!name && (emailFrames.get(window)?.has(name) ?? false);

interface FrameFacts {
  name: string;
  url: string;
  frames: readonly unknown[];
}

/** A direct child of this window that is one of its email frames, loading or showing its email. */
export function isEmailFrame(contents: Pick<WebContents, 'id'>, frame: FrameFacts): boolean {
  return (
    isEmailFrameName(contents.id, frame.name) &&
    (frame.url === EMAIL_FRAME_URL || EMAIL_FRAME_LOADING_URLS.has(frame.url)) &&
    frame.frames.length === 0
  );
}

export const mediaFrameTreeIsTrusted = (contents: Pick<WebContents, 'mainFrame' | 'id'>): boolean =>
  contents.mainFrame.frames.every((frame) => isEmailFrame(contents, frame));
