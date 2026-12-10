// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { setBriefForTests } from '../../lib/brief';
import { InboxStarredMessages } from './InboxStarredMessages';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('offers a sender profile separately from the starred record button', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const onOpen = vi.fn();
  setBriefForTests({
    inboxStarredMessages: async () => ({
      items: [
        {
          item: {
            id: 'm',
            source: 'slack',
            accountId: 'a',
            title: null,
            preview: 'Hello',
            timestamp: 1,
            context: 'work',
            who: {
              kind: 'person',
              name: 'Ana',
              to: false,
              more: 0,
              identity: 'slack:A:U1',
              contact: { id: 'ana', name: 'Ana', verified: true, avatarUri: null },
            },
          },
          state: { recordId: 'm', starred: true, sync: 'local', failure: null, providerOrigin: null },
        },
      ],
      nextCursor: null,
    }),
  });
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(InboxStarredMessages, {
          conversation: {
            source: 'slack',
            accountId: 'a',
            identity: { kind: 'native', id: 'c' },
          },
          count: 1,
          onOpen,
        }),
      ),
    ),
  );
  await act(async () => host.querySelector<HTMLButtonElement>('.inbox-starred-messages__toggle')!.click());
  expect(host.querySelector('[data-contact-profile-trigger="ana"]')).not.toBeNull();
  expect(host.querySelector('.inbox-starred-messages__item [role="button"]')).toBeNull();
  await act(async () => root.unmount());
  setBriefForTests(null);
  host.remove();
});
