// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { MessageAttachments } from './MessageDetail';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('offers Download for a withheld iMessage file without showing transfer progress', () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  const onAttachment = vi.fn();
  try {
    act(() =>
      root.render(
        React.createElement(MessageAttachments, {
          attachments: [
            {
              id: 'file',
              filename: 'photo.png',
              mimeType: 'image/png',
              size: 25_000_000,
              bytes: null,
              state: 'on-demand',
              error: null,
            },
          ],
          enabled: true,
          onAttachment,
        }),
      ),
    );
    const download = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Download',
    );
    expect(download).toBeDefined();
    expect(container.querySelector('[role="status"]')).toBeNull();
    act(() => download!.click());
    expect(onAttachment).toHaveBeenCalledWith('file', 'fetch');
  } finally {
    act(() => root.unmount());
  }
});
