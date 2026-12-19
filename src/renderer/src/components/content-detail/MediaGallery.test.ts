// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { LightboxExternalProps } from 'yet-another-react-lightbox';
import type { ContentMediaManifest } from '../../../../shared/web/contentMedia';
const props = vi.hoisted(() => ({ current: null as LightboxExternalProps | null }));
vi.mock('yet-another-react-lightbox', () => ({
  default: (value: LightboxExternalProps) => {
    props.current = value;
    return null;
  },
}));
vi.mock('./AudioPreview', () => ({ default: () => null }));
import Fullscreen from 'yet-another-react-lightbox/plugins/fullscreen';
import MediaGallery from './MediaGallery';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it('uses supplied controls with no autoplay/preload and preserves the current attachment when another arrives', async () => {
  const node = document.createElement('div');
  document.body.append(node);
  const root = createRoot(node);
  const manifest: ContentMediaManifest = {
    recordId: 'r',
    accountId: 'a',
    source: 'gmail',
    revision: 1,
    grantId: 'g',
    attachments: [
      {
        id: 'photo',
        filename: 'photo.png',
        kind: 'image',
        mimeType: 'image/png',
        state: 'downloaded',
        url: 'brief-media://photo',
      },
      {
        id: 'clip',
        filename: 'clip.webm',
        kind: 'video',
        mimeType: 'video/webm',
        state: 'downloaded',
        url: 'brief-media://clip',
      },
    ],
  };
  try {
    await act(async () => root.render(React.createElement(MediaGallery, { manifest })));
    expect(props.current?.plugins).toHaveLength(6);
    expect(props.current?.render?.slide).toBeTypeOf('function');
    expect(props.current?.carousel).toMatchObject({ finite: true, preload: 0 });
    expect(props.current?.video).toMatchObject({
      autoPlay: false,
      preload: 'metadata',
      controls: true,
      disableRemotePlayback: true,
    });
    await act(async () => props.current?.on?.view?.({ index: 1 }));
    await act(async () =>
      root.render(
        React.createElement(MediaGallery, {
          manifest: { ...manifest, attachments: [manifest.attachments[1]!, manifest.attachments[0]!] },
        }),
      ),
    );
    expect(props.current?.index).toBe(0);
    expect(props.current?.slides?.[0]).toMatchObject({
      type: 'video',
      sources: [{ src: 'brief-media://clip', type: 'video/webm' }],
    });
    expect(props.current?.plugins).toContain(Fullscreen);
    const pane = { index: 1, count: 6, onIndexChange: vi.fn() };
    await act(async () =>
      root.render(
        React.createElement(MediaGallery, { manifest: { ...manifest, attachments: [manifest.attachments[0]!] }, pane }),
      ),
    );
    expect(props.current?.plugins).not.toContain(Fullscreen);
    expect(props.current?.index).toBe(1);
    expect(props.current?.slides).toHaveLength(6);
    expect(props.current?.slides?.[1]).toMatchObject({ src: 'brief-media://photo' });
    expect(props.current?.video?.controlsList).toContain('nofullscreen');
    await act(async () => props.current?.on?.view?.({ index: 2 }));
    expect(pane.onIndexChange).toHaveBeenCalledWith(2);
  } finally {
    act(() => root.unmount());

    node.remove();
  }
});
