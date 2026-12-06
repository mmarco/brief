import { allowEmailFrame, forgetEmailFrames } from './frameTree';
import { expect, it } from 'vitest';
import { mediaRange, mediaResponse } from './sourceMediaProtocol';
import { parseMediaUrl } from './contentMedia';
import { mkdtemp, writeFile, open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
it.each(['image/png', 'audio/mp4', 'video/mp4'])(
  'streams a verified %s derivative with HEAD/ranges and mid-stream revocation',
  async (mimeType) => {
    const root = await mkdtemp(join(tmpdir(), 'brief-derivative-protocol-')),
      path = join(root, 'owned'),
      bytes = Buffer.alloc(2 * 1024 * 1024, 42);
    await writeFile(path, bytes);
    const abort = new AbortController();
    const media = {
      open: async () => {
        const file = await open(path, 'r'),
          info = await file.stat();
        return {
          file,
          mimeType,
          signal: abort.signal,
          identity: { device: info.dev, inode: info.ino, size: info.size, mtimeMs: info.mtimeMs },
        };
      },
    };
    const url = 'brief-media://content/' + 'a'.repeat(64) + '/' + 'b'.repeat(64);
    try {
      const head = await mediaResponse(media, new Request(url, { method: 'HEAD', headers: { Range: 'bytes=5-12' } }));
      expect(head.status).toBe(206);
      expect(head.headers.get('content-length')).toBe('8');
      expect(await head.text()).toBe('');
      const range = await mediaResponse(media, new Request(url, { headers: { Range: 'bytes=5-12' } }));
      expect(range.status).toBe(206);
      expect(range.headers.get('content-type')).toBe(mimeType);
      expect(Buffer.from(await range.arrayBuffer())).toEqual(bytes.subarray(5, 13));
      expect((await mediaResponse(media, new Request(url, { headers: { Range: 'bytes=9999999-' } }))).status).toBe(416);
      const response = await mediaResponse(media, new Request(url)),
        reader = response.body!.getReader();
      expect((await reader.read()).done).toBe(false);
      abort.abort();
      await expect(
        (async () => {
          while (!(await reader.read()).done) {
            /* Drain only the bounded queued chunks. */
          }
        })(),
      ).rejects.toThrow('media-released');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
it('accepts exact capabilities only, refusing path aliases and other destinations', () => {
  const url = `brief-media://content/${'a'.repeat(64)}/${'b'.repeat(64)}`;
  expect(parseMediaUrl(url)).toEqual({ grant: 'a'.repeat(64), file: 'b'.repeat(64) });
  for (const value of [
    url + '?path=/private',
    url + '#x',
    url + '/..',
    url.replace('content', 'other'),
    url.replace('brief-media', 'https'),
    'file:///private/image',
  ])
    expect(parseMediaUrl(value)).toBeNull();
});
it('validates ranges and clamps legitimate open-ended and suffix ranges', () => {
  expect(mediaRange(null, 10)).toEqual({ start: 0, end: 9, partial: false });
  expect(mediaRange('bytes=2-4', 10)).toEqual({ start: 2, end: 4, partial: true });
  expect(mediaRange('bytes=2-', 10)).toEqual({ start: 2, end: 9, partial: true });
  expect(mediaRange('bytes=-3', 10)).toEqual({ start: 7, end: 9, partial: true });
  expect(mediaRange('bytes=0-100', 10)).toEqual({ start: 0, end: 9, partial: true });
  for (const value of [
    'bytes=-0',
    'bytes=10-',
    'bytes=9-2',
    'bytes=0-1,2-3',
    'bytes=-',
    'bytes=9007199254740992-',
    'bytes=-9007199254740992',
    'bytes=0-9007199254740992',
    'items=0-2',
  ])
    expect(mediaRange(value, 10)).toBeNull();
  expect(mediaRange('bytes=0-', 0)).toBeNull();
});
it('refuses ungranted resources and writes before opening a file', async () => {
  let calls = 0;
  const media = {
    open: async () => {
      calls++;
      return null;
    },
  };
  expect((await mediaResponse(media, new Request('brief-media://content/no-grant'))).status).toBe(403);
  expect((await mediaResponse(media, new Request('brief-media://content/no-grant', { method: 'POST' }))).status).toBe(
    405,
  );
  expect(calls).toBe(1);
});

import type { WebContents, WebFrameMain, Protocol, OnBeforeRequestListenerDetails } from 'electron';
import { isMediaRequestAllowed, registerMediaScheme } from './sourceMediaProtocol';
it('allows only an owned trusted top-frame decoder and fails closed without identity', () => {
  const frame = {
    parent: null,
    url: 'file:///app/index.html#/content/item',
    processId: 3,
    routingId: 4,
    frames: [],
  } as unknown as WebFrameMain;
  const contents = { id: 1, mainFrame: frame } as WebContents;
  const request = { frame, webContents: contents, url: 'brief-media://content/granted', resourceType: 'image' } as Pick<
    OnBeforeRequestListenerDetails,
    'frame' | 'webContents' | 'url' | 'resourceType'
  >;
  const check = { rendererUrl: () => 'file:///app/index.html', isBriefWindow: (c: WebContents) => c.id === 1 };
  const media = {
    allowed: (owner: { window: number; frame: string }, url: string) =>
      owner.window === 1 && owner.frame === '3:4' && url === request.url,
  };
  expect(isMediaRequestAllowed(request, media, check)).toBe(true);
  const { webContents: _contents, ...missingContents } = request;
  expect(isMediaRequestAllowed(missingContents, media, check)).toBe(false);
  for (const change of [
    { frame: null },
    { webContents: { id: 1, mainFrame: { ...frame, frames: [frame] } } as WebContents },
    { frame: { ...frame, parent: frame } as WebFrameMain },
    { frame: { ...frame, url: 'https://foreign.invalid' } as WebFrameMain },
    { webContents: { id: 2 } as WebContents },
    { url: 'brief-media://content/unguessed' },
    { resourceType: 'xhr' as const },
    { resourceType: 'mainFrame' as const },
  ])
    expect(isMediaRequestAllowed({ ...request, ...change }, media, check)).toBe(false);

  // native-email-rendering D5: the email original view's script-free srcdoc frame keeps the parent's media working;
  // any other child frame, or a frame inside the email frame, still refuses every decoder request.
  allowEmailFrame(1, 'brief-email-a');
  const emailFrame = {
    parent: frame,
    name: 'brief-email-a',
    url: 'about:srcdoc',
    processId: 3,
    routingId: 9,
    frames: [],
  } as unknown as WebFrameMain;
  const withChildren = (...children: WebFrameMain[]) =>
    ({ id: 1, mainFrame: { ...frame, frames: children } }) as unknown as WebContents;
  expect(isMediaRequestAllowed({ ...request, webContents: withChildren(emailFrame) }, media, check)).toBe(true);
  // While the email frame loads, Electron reports its URL as '' (verified) or about:blank.
  expect(
    isMediaRequestAllowed(
      { ...request, webContents: withChildren({ ...emailFrame, url: '' } as WebFrameMain) },
      media,
      check,
    ),
  ).toBe(true);
  expect(
    isMediaRequestAllowed(
      { ...request, webContents: withChildren({ ...emailFrame, url: 'about:blank' } as WebFrameMain) },
      media,
      check,
    ),
  ).toBe(true);
  expect(
    isMediaRequestAllowed(
      { ...request, webContents: withChildren({ ...emailFrame, url: 'https://foreign.invalid' } as WebFrameMain) },
      media,
      check,
    ),
  ).toBe(false);
  expect(
    isMediaRequestAllowed(
      { ...request, webContents: withChildren({ ...emailFrame, frames: [emailFrame] } as unknown as WebFrameMain) },
      media,
      check,
    ),
  ).toBe(false);
  // A foreign about:blank child (no live email frame name) refuses every decoder request.
  expect(
    isMediaRequestAllowed(
      { ...request, webContents: withChildren({ ...emailFrame, name: '', url: 'about:blank' } as WebFrameMain) },
      media,
      check,
    ),
  ).toBe(false);
  forgetEmailFrames(1);
  expect(isMediaRequestAllowed({ ...request, webContents: withChildren(emailFrame) }, media, check)).toBe(false);
});

import { emailImageRequestAllowed, isChildFrameWebRequest } from '../emailOriginal/emailImageProtocol';
it('serves email images only to an email frame of a trusted window holding the grant, and cancels its web requests', () => {
  const top = { parent: null, url: 'file:///app/index.html#/inbox', processId: 3, routingId: 4, frames: [] };
  allowEmailFrame(1, 'brief-email-b');
  const emailFrame = {
    parent: top,
    name: 'brief-email-b',
    url: 'about:srcdoc',
    processId: 3,
    routingId: 9,
    frames: [],
  } as unknown as WebFrameMain;
  const contents = { id: 1, mainFrame: { ...top, frames: [emailFrame] } } as unknown as WebContents;
  const check = { rendererUrl: () => 'file:///app/index.html', isBriefWindow: (c: WebContents) => c.id === 1 };
  const images = { allowed: (window: number, url: string) => window === 1 && url === 'brief-email-image://g/r0' };
  const request = {
    frame: emailFrame,
    webContents: contents,
    url: 'brief-email-image://g/r0',
    resourceType: 'image' as const,
  };
  const allowed = (change: object) => emailImageRequestAllowed({ ...request, ...change }, images as never, check);
  expect(allowed({})).toBe(true);
  for (const change of [
    { frame: top as unknown as WebFrameMain },
    { frame: { ...emailFrame, url: 'https://foreign.invalid' } },
    { frame: { ...emailFrame, parent: emailFrame } },
    { frame: { ...emailFrame, name: 'forged' } },
    { url: 'brief-email-image://g/other' },
    { resourceType: 'xhr' as const },
    { webContents: { ...contents, id: 2 } },
    { frame: null },
  ])
    expect(allowed(change)).toBe(false);

  const web = { ...request, url: 'https://tracker.example/p.gif' };
  expect(isChildFrameWebRequest(web, check)).toBe(true);
  expect(isChildFrameWebRequest({ ...web, frame: top as unknown as WebFrameMain }, check)).toBe(false);
  expect(isChildFrameWebRequest({ ...web, webContents: { ...contents, id: 2 } as WebContents }, check)).toBe(false);
});
it('registers decoder privileges without CSP bypass, fetch or service workers', () => {
  let value: unknown;
  registerMediaScheme({
    registerSchemesAsPrivileged: (v) => {
      value = v;
    },
  } as Pick<Protocol, 'registerSchemesAsPrivileged'>);
  expect(value).toEqual([{ scheme: 'brief-media', privileges: { standard: true, secure: true, stream: true } }]);
});
