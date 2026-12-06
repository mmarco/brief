// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { WhatsappGroupCreation } from './WhatsappGroupCreation';

let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => {
  root?.unmount();
  host?.remove();
  root = null;
  host = null;
});

it('separates preparing a group from the explicit Create group effect', async () => {
  const onCreate = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      createElement(WhatsappGroupCreation, {
        name: 'Family',
        members: ['1@s.whatsapp.net', '2@s.whatsapp.net'],
        busy: false,
        onCreate,
      }),
    ),
  );
  expect(host.textContent).toContain('Family');
  expect(host.textContent).toContain('2 selected members');
  expect(onCreate).not.toHaveBeenCalled();
  await act(async () => (host!.querySelector('button') as HTMLButtonElement).click());
  expect(onCreate).toHaveBeenCalledTimes(1);
  expect(host.textContent).not.toContain('Message sent');
});
