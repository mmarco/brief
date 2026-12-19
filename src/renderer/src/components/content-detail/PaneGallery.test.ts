// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { mediaExample } from '../../../preview/data/mediaExample';
import type { ContentMediaManifest } from '../../../../shared/web/contentMedia';
import { PaneGallery } from './PaneGallery';
const state = vi.hoisted(() => ({ manifest: null as ContentMediaManifest | null, error: false, loading: false }));
vi.mock('../../lib/useContentMedia', () => ({ useContentMedia: () => state }));
vi.mock('./MediaGallery', () => ({
  default: ({ manifest }: { manifest: ContentMediaManifest | null }) =>
    React.createElement('output', null, manifest?.attachments.map((file) => file.id).join(',') ?? 'unavailable'),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it('renders only the selected file and clears it on replacement, account mismatch or loss of access', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const item = {
    accountId: mediaExample.accountId,
    displayId: mediaExample.recordId,
    recordId: 'original',
    fileId: mediaExample.attachments[0]!.id,
  };
  const show = async (displayId = item.displayId) => {
    await act(async () =>
      root.render(
        React.createElement(PaneGallery, { item: { ...item, displayId }, index: 0, count: 2, onIndexChange: vi.fn() }),
      ),
    );
    return host.textContent;
  };
  try {
    state.manifest = {
      ...mediaExample,
      attachments: [...mediaExample.attachments, { ...mediaExample.attachments[0]!, id: 'another' }],
    };
    expect(await show()).toBe(item.fileId);
    expect(await show('next-record')).toBe('unavailable');
    state.manifest = { ...mediaExample, accountId: 'different' };
    expect(await show()).toBe('unavailable');
    state.manifest = mediaExample;
    state.error = true;
    expect(await show()).toBe('unavailable');
    state.error = false;
    state.manifest = null;
    expect(await show()).toBe('unavailable');
  } finally {
    act(() => root.unmount());
  }
});
