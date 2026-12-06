// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { AttachmentFilenameButton } from './AttachmentFilenameButton';
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
it('activates only an available filename and preserves the full accessible name', async () => {
  const host = document.createElement('div'),
    root = createRoot(host),
    activate = vi.fn();
  document.body.append(host);
  const props = { filename: 'the-long-original-filename.pdf', size: 900, onActivate: activate };
  await act(async () => root.render(React.createElement(AttachmentFilenameButton, props)));
  await act(async () => host.querySelector('button')!.click());
  expect(activate).toHaveBeenCalledOnce();
  expect(host.querySelector('button')?.textContent).toContain('the-long-original-filename.pdf');
  await act(async () =>
    root.render(
      React.createElement(AttachmentFilenameButton, {
        ...props,
        disabled: true,
        unavailableReason: 'Download not ready',
      }),
    ),
  );
  await act(async () => host.querySelector('button')!.click());
  expect(activate).toHaveBeenCalledOnce();
  expect(host.querySelector('button')?.title).toContain('Download not ready');
  act(() => root.unmount());
  host.remove();
});
