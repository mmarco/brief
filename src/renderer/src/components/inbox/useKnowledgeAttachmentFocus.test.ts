// @vitest-environment jsdom
import React, { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useKnowledgeAttachmentFocus } from './useKnowledgeAttachmentFocus';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;

function Harness({ attachmentId, passive }: { attachmentId: string; passive?: boolean }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  useKnowledgeAttachmentFocus(ref, attachmentId, passive);
  return React.createElement('div', { ref });
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it('scrolls and focuses only the stored attachment row once it mounts', async () => {
  await act(async () => root.render(React.createElement(Harness, { attachmentId: 'exact-file' })));
  const reader = host.firstElementChild!;
  const other = document.createElement('li');
  other.dataset.attachmentId = 'other-file';
  reader.append(other);
  const exact = document.createElement('li');
  exact.dataset.attachmentId = 'exact-file';
  exact.tabIndex = -1;
  exact.innerHTML = '<button>Exact file</button>';
  const scroll = vi.fn();
  exact.scrollIntoView = scroll;
  reader.append(exact);
  await act(async () => {
    await Promise.resolve();
  });
  expect(scroll).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(exact);
  reader.append(document.createElement('span'));
  await act(async () => {
    await Promise.resolve();
  });
  expect(scroll).toHaveBeenCalledTimes(1);
});
it('highlights the attachment in the message pane without stealing keyboard focus', async () => {
  await act(async () => root.render(React.createElement(Harness, { attachmentId: 'file', passive: true })));
  const li = document.createElement('li');
  li.dataset.attachmentId = 'file';
  li.tabIndex = -1;
  li.scrollIntoView = vi.fn();
  host.firstElementChild!.append(li);
  await act(async () => {
    await Promise.resolve();
  });
  expect(li.dataset.knowledgeOrigin).toBe('true');
  expect(document.activeElement).not.toBe(li);
});
