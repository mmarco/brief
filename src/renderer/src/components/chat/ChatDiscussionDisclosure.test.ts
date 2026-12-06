// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../../../shared/web/chat';
import { ChatDiscussionDisclosure } from './ChatDiscussionDisclosure';
const history = vi.hoisted(() => vi.fn());
const route = vi.hoisted(() => vi.fn());
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
function RouteProbe(): null {
  const location = useLocation();
  route(`${location.pathname}${location.search}`);
  return null;
}
it('opens one Slack Thread route from a summary and switches to another parent', async () => {
  const host = document.createElement('div'),
    root = createRoot(host);
  document.body.append(host);
  const message = {
    id: 'r',
    nativeId: 'root',
    parentId: null,
    replyCount: 9,
    slackThread: { held: 4, people: ['Anna Lopez', 'Priya Rao'], lastReplyAt: Date.now() - 3_600_000 },
    conversation: { source: 'slack', accountId: 'a', nativeConversationId: 'c' },
  } as ChatMessage;
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/chat/conversation/a/c?source=slack'] },
        React.createElement(
          React.Fragment,
          null,
          React.createElement(ChatDiscussionDisclosure, {
            message,
            renderDiscussion: (parentId) => {
              history(parentId);
              return React.createElement('div', null, 'Held replies');
            },
          }),
          React.createElement(RouteProbe),
        ),
      ),
    ),
  );
  expect(history).not.toHaveBeenCalled();
  const button = host.querySelector('button')!;
  expect(button.getAttribute('aria-label')).toContain('Open Thread · 4 replies');
  expect(button.getAttribute('aria-label')).toContain('Anna Lopez');
  expect(button.getAttribute('aria-label')).toContain('Last reply');
  expect(button.querySelectorAll('.chat-message__thread-people .avatar')).toHaveLength(2);
  expect(button.querySelector<HTMLTimeElement>('.chat-message__thread-recency time')?.dateTime).toBe(
    new Date(message.slackThread!.lastReplyAt!).toISOString(),
  );
  await act(async () => button.click());
  expect(history).not.toHaveBeenCalled();
  expect(host.querySelector('[role="region"]')).toBeNull();
  expect(route.mock.lastCall?.[0]).toContain('parent=root');
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(
          React.Fragment,
          null,
          React.createElement(ChatDiscussionDisclosure, {
            message: { ...message, id: 'second', nativeId: 'second', replyCount: 2 },
            renderDiscussion: () => React.createElement('div', null, 'Second replies'),
          }),
          React.createElement(RouteProbe),
        ),
      ),
    ),
  );
  await act(async () => host.querySelector('button')!.click());
  expect(route.mock.lastCall?.[0]).toContain('parent=second');
  expect(history).not.toHaveBeenCalled();
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(ChatDiscussionDisclosure, {
          message: { ...message, conversation: { ...message.conversation, source: 'whatsapp' } },
        }),
      ),
    ),
  );
  expect(host.querySelector('button')).toBeNull();
  await act(async () => root.unmount());
  host.remove();
});

it('uses held native counts for iMessage when the source reports no reply count', async () => {
  const host = document.createElement('div'),
    root = createRoot(host);
  document.body.append(host);
  const message = {
    id: 'imessage:root',
    nativeId: 'root',
    parentId: null,
    replyCount: null,
    conversation: { source: 'imessage', accountId: 'a', nativeConversationId: 'c' },
  } as ChatMessage;
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(ChatDiscussionDisclosure, {
          message,
          discussion: { held: 2, reported: null, incomplete: true },
          renderDiscussion: (parentId) => React.createElement('div', null, parentId),
        }),
      ),
    ),
  );
  expect(host.querySelector('button')?.textContent).toContain('2 held replies');
  expect(host.querySelector('button')?.textContent).toContain('Partial history');
  const button = host.querySelector('button')!;
  await act(async () => button.click());
  expect(host.querySelector('[role="region"]')?.textContent).toContain('root');
  await act(async () =>
    host
      .querySelector('[role="region"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  );
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(button);
  await act(async () => root.unmount());
  host.remove();
});
