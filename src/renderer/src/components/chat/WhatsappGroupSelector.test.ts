// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act, createElement } from 'react';
import { WhatsappGroupSelector } from './WhatsappGroupSelector';
import { setBriefForTests } from '../../lib/brief.js';

let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => {
  root?.unmount();
  host?.remove();
  root = null;
  host = null;
  setBriefForTests(null);
});

// Moved from WhatsappSendControls.test.ts when the send panels left the composer (messaging-polish D4).
it('resolves uncertain group only from a selected held account group, without creating or sending', async () => {
  const catalog = vi.fn(async () => ({
    items: [
      {
        source: 'whatsapp',
        accountId: 'account',
        nativeConversationId: '789@g.us',
        kind: 'group',
        label: 'Family',
        unavailable: false,
        enabled: true,
      },
    ],
    nextCursor: null,
  }));
  setBriefForTests({ chatConversations: catalog });
  const onChoose = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(createElement(WhatsappGroupSelector, { accountId: 'account', busy: false, onChoose })),
  );
  expect(host.querySelector('input[placeholder="123456@g.us"]')).toBeNull();
  expect(catalog).toHaveBeenCalledWith(
    expect.objectContaining({ scope: { sources: ['whatsapp'], accountIds: ['account'] }, kinds: ['group'], limit: 50 }),
  );
  const select = host.querySelector<HTMLSelectElement>('select[aria-label="Existing WhatsApp group"]')!;
  await act(async () => {
    select.value = '789@g.us';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () =>
    [...host!.querySelectorAll('button')].find((button) => button.textContent === 'Use selected group')!.click(),
  );
  expect(onChoose).toHaveBeenCalledTimes(1);
  expect(onChoose).toHaveBeenCalledWith('789@g.us');
});
