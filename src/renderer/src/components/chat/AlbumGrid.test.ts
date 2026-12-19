// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { it, expect, vi } from 'vitest';
import { PaneMediaPreview } from '../content-detail/PaneMediaPreview';
import { AlbumGrid } from './AlbumGrid';
import type { ChatMessage } from '../../../../shared/web/chat';
vi.mock('../../lib/useVisibleAttachmentThumbnails', () => ({
  useVisibleAttachmentThumbnails: () => new Map([['hd', [{ id: 'filehd', url: 'data:still' }]]]),
}));
vi.mock('../content-detail/PaneGallery', () => ({
  PaneGallery: ({ index, count, item }: { index: number; count: number; item: { displayId: string } }) =>
    React.createElement('output', null, [index + 1, count, item.displayId].join('/')),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('../content-detail/ContentMedia', () => ({ ContentMedia: () => null }));
const member = (id: string) =>
  ({
    id,
    conversation: { accountId: 'a' },
    detail: {
      source: 'whatsapp',
      attachments: [{ id: 'file' + id, state: 'downloaded', mimeType: id === '4' ? 'video/mp4' : 'image/jpeg' }],
      reactions: [],
    },
  }) as unknown as ChatMessage;
it('keeps six positions, opens the fourth tile and uses the original action owner for HD', async () => {
  const host = document.createElement('section');
  document.body.append(host);
  const root = createRoot(host);
  const members = ['1', '2', '3', '4', '5', '6'].map(member);
  const render = async () =>
    act(async () =>
      root.render(
        React.createElement(PaneMediaPreview, {
          readerKey: 'chat',
          children: React.createElement(AlbumGrid, {
            members,
            hdCopies: new Map([['2', member('hd')]]),
            renderActions: (m) => React.createElement('span', { 'data-owner': m.id }, m.id),
          }),
        }),
      ),
    );
  try {
    await render();
    const open = (n: number) =>
      act(() => host.querySelectorAll<HTMLButtonElement>('.album-grid__open')[n - 1]!.click());
    expect(host.querySelector('.album-grid__more')?.textContent).toBe('+2');
    open(2);
    expect(host.querySelector('output')?.textContent).toBe('2/6/hd');
    expect(host.querySelector('.pane-media-preview [data-owner="2"]')).toBeTruthy();
    members.push(member('7'));
    await render();
    expect(host.querySelector('output')?.textContent).toBe('2/6/hd');
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Close preview"]')!.click());
    open(4);
    expect(host.querySelector('output')?.textContent).toBe('4/7/4');
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
