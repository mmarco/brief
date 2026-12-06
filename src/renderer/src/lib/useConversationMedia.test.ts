// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ContentMediaManifest } from '../../../shared/web/contentMedia.js';
import { useConversationMedia } from './useConversationMedia.js';
import { brief, setBriefForTests } from './brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root, latest: ReturnType<typeof useConversationMedia>;
const released: string[] = [];
const manifest = (recordId: string): ContentMediaManifest => ({
  recordId,
  accountId: 'a',
  source: 'whatsapp',
  revision: 1,
  grantId: `grant-${recordId}`,
  attachments: [
    {
      id: `${recordId}-img`,
      filename: 'IMG.jpg',
      kind: 'image',
      mimeType: 'image/jpeg',
      state: 'downloaded',
      url: null,
      preview: 'unprepared',
    },
  ],
});
beforeEach(() => {
  released.length = 0;
  host = document.createElement('div');
  root = createRoot(host);
  setBriefForTests({
    contactMediaPreviews: vi.fn(async (ids: string[]) => ids.map(manifest)),
    prepareContentMedia: vi.fn(async (request: { fileId: string }) => ({
      id: request.fileId,
      filename: 'IMG.jpg',
      kind: 'image',
      mimeType: 'image/jpeg',
      state: 'downloaded',
      url: `brief-media://content/g/${request.fileId}`,
      preview: 'limited',
    })),
    releaseContentMedia: vi.fn(async (id: string) => {
      released.push(id);
    }),
  });
});
afterEach(() => {
  act(() => root.unmount());
});
function Probe({ scope = 'A' }: { scope?: string }): null {
  latest = useConversationMedia(scope);
  return null;
}

it('leases rows in view, prepares their stills, and balances every lease with a release as rows scroll away and on unmount', async () => {
  await act(async () => {
    root.render(React.createElement(Probe));
  });
  await act(async () => latest.inView(['r1', 'r2']));
  await act(async () => {});
  expect(latest.thumbnails.get('r1')?.[0]).toMatchObject({ url: 'brief-media://content/g/r1-img', preview: 'limited' });
  expect(brief().prepareContentMedia).toHaveBeenCalledWith(
    expect.objectContaining({ grantId: 'grant-r1', page: 0, normalize: false }),
  );
  await act(async () => latest.inView(['r2', 'r3']));
  await act(async () => {});
  expect(released).toContain('grant-r1');
  expect(latest.thumbnails.has('r1')).toBe(false);
  expect(latest.thumbnails.has('r3')).toBe(true);
  // No record is leased twice while held.
  expect(
    (brief().contactMediaPreviews as ReturnType<typeof vi.fn>).mock.calls.flat(2).filter((id) => id === 'r2'),
  ).toHaveLength(1);
  act(() => root.unmount());
  root = createRoot(host);
  const grants = released.filter((id) => id.startsWith('grant-'));
  expect(grants.sort()).toEqual(['grant-r1', 'grant-r2', 'grant-r3']);
  // Every prepared still's token is released with its grant.
  expect(released.filter((id) => !id.startsWith('grant-'))).toHaveLength(3);
});

it('releases a lease that arrives after its row left the view', async () => {
  let answer: (m: ContentMediaManifest[]) => void = () => undefined;
  Object.assign(brief(), {
    contactMediaPreviews: vi.fn(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    ),
  });
  await act(async () => {
    root.render(React.createElement(Probe));
  });
  await act(async () => latest.inView(['r1']));
  await act(async () => latest.inView([]));
  await act(async () => answer([manifest('r1')]));
  expect(released).toEqual(['grant-r1']);
  expect(latest.thumbnails.size).toBe(0);
});

it('holds at most 20 rows at once however many are in view, and leases the rest as rows leave', async () => {
  await act(async () => {
    root.render(React.createElement(Probe));
  });
  const rows = Array.from({ length: 45 }, (_, i) => `r${i}`);
  await act(async () => latest.inView(rows));
  await act(async () => {});
  const asked = () =>
    (brief().contactMediaPreviews as ReturnType<typeof vi.fn>).mock.calls.flatMap((c) => c[0] as string[]);
  expect(asked()).toHaveLength(20);
  expect(latest.thumbnails.size).toBe(20);
  await act(async () => latest.inView(rows.slice(10)));
  await act(async () => {});
  expect(latest.thumbnails.size).toBe(20);
  expect(new Set(asked()).size).toBe(30);
});

it('releases every grant when the conversation changes to another Contact or filter', async () => {
  await act(async () => {
    root.render(React.createElement(Probe, { scope: 'A' }));
  });
  await act(async () => latest.inView(['r1', 'r2']));
  await act(async () => {});
  await act(async () => {
    root.render(React.createElement(Probe, { scope: 'B' }));
  });
  expect(released.filter((id) => id.startsWith('grant-')).sort()).toEqual(['grant-r1', 'grant-r2']);
  expect(latest.thumbnails.size).toBe(0);
});
