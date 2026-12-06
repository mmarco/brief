// @vitest-environment jsdom
/** A citation opened from the Assistant dock (assistant-dock "A dock citation opens the cited record beside the dock"). */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AskThreadSelection } from '../../../shared/web/askThreadReader';
import { setBriefForTests } from '../lib/brief.js';
import { CitedSourcePage } from './CitedSourcePage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type PaneProps = {
  selection: AskThreadSelection;
  sourceOnBranch?: boolean;
  onSelect(id: string): void;
  onClose(): void;
};
const pane = vi.hoisted(() => ({ props: null as unknown }));
vi.mock('../components/ask/AskThreadPane', () => ({
  AskThreadPane: (props: unknown) => {
    pane.props = props;
    return React.createElement('div', { 'data-testid': 'pane' });
  },
}));
const shown = (): PaneProps => pane.props as PaneProps;

const view = (head: string, branch: string[] = ['question', 'answer']) => ({
  chat: { id: 'c1', headMessageId: head },
  messages: branch.map((id) => ({ id })),
  items: [
    { id: 'copy-0', messageId: 'answer' },
    { id: 'copy-other', messageId: 'abandoned' },
  ],
  toolCalls: [],
});
let getChat: ReturnType<typeof vi.fn>;
let chatState: ((event: { chatId: string }) => void) | undefined;
let host: HTMLDivElement, root: Root;
function Where(): JSX.Element {
  const location = useLocation();
  return React.createElement('output', null, location.pathname + location.search);
}
const where = () => host.querySelector('output')?.textContent;
const mount = (entries: string[], index = entries.length - 1) =>
  act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: entries, initialIndex: index },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, { path: '/cited/:chatId', element: React.createElement(CitedSourcePage) }),
          React.createElement(Route, { path: '*', element: React.createElement('p', null, 'Elsewhere') }),
        ),
        React.createElement(Where),
      ),
    ),
  );
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  pane.props = null;
  chatState = undefined;
  getChat = vi.fn(async () => view('answer'));
  setBriefForTests({
    getChat,
    onChatState: (listener: (event: { chatId: string }) => void) => {
      chatState = listener;
      return () => undefined;
    },
    onChatTool: () => () => undefined,
    onChatDelta: () => () => undefined,
    onChatsChanged: () => () => undefined,
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

// Value: protects=the page hands the shared reader the cited copy with the chat's current head, and says the copy is
// on the shown branch; fails_when=the reader gets another item, a stale head (main refuses it) or no branch fact;
// why_new=refine-dock-citations-and-inbox-controls 5.4
it('opens the cited copy in the shared reader with the head of the chat', async () => {
  await mount(['/cited/c1?thread=copy-0']);
  expect(host.querySelector('[data-testid="cited-source-page"] [data-testid="pane"]')).not.toBeNull();
  expect(getChat).toHaveBeenCalledWith('c1');
  expect(shown().selection).toEqual({ chatId: 'c1', itemId: 'copy-0', headMessageId: 'answer' });
  expect(shown().sourceOnBranch).toBe(true);
});

it('reads the chat again when it changes, so the reader keeps the current head', async () => {
  await mount(['/cited/c1?thread=copy-0']);
  getChat.mockResolvedValue(view('answer-2', ['question', 'answer', 'follow-up', 'answer-2']));
  // Another chat's event reads nothing.
  await act(async () => chatState!({ chatId: 'other' }));
  expect(getChat).toHaveBeenCalledTimes(1);
  await act(async () => chatState!({ chatId: 'c1' }));
  expect(getChat).toHaveBeenCalledTimes(2);
  expect(shown().selection.headMessageId).toBe('answer-2');
  expect(shown().sourceOnBranch).toBe(true);
});

it('says when the cited copy is on another branch, and keeps a chosen message in the address', async () => {
  await mount(['/cited/c1?thread=copy-other&threadRecord=m2']);
  expect(shown().selection).toEqual({ chatId: 'c1', itemId: 'copy-other', headMessageId: 'answer', recordId: 'm2' });
  expect(shown().sourceOnBranch).toBe(false);
  await act(async () => shown().onSelect('m3'));
  expect(where()).toBe('/cited/c1?thread=copy-other&threadRecord=m3');
});

it('shows a notice and no reader for a chat or a citation that is gone', async () => {
  getChat.mockResolvedValue(null);
  await mount(['/cited/c1?thread=copy-0']);
  expect(host.querySelector('[data-testid="pane"]')).toBeNull();
  expect(host.querySelector('[role="status"]')?.textContent).toContain('This citation is no longer available.');
  act(() => root.unmount());
  root = createRoot(host);
  getChat.mockResolvedValue(view('answer'));
  await mount(['/cited/c1']);
  expect(host.querySelector('[data-testid="pane"]')).toBeNull();
  expect(host.querySelector('[role="status"]')?.textContent).toContain('This citation is no longer available.');
});

it('offers Retry when the chat cannot be read', async () => {
  getChat.mockRejectedValueOnce(new Error('closed'));
  await mount(['/cited/c1?thread=copy-0']);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not read this citation.');
  const retry = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Retry')!;
  await act(async () => retry.click());
  expect(host.querySelector('[data-testid="pane"]')).not.toBeNull();
});

it('Close opens Priorities when the cited address has no earlier screen', async () => {
  await mount(['/cited/c1?thread=copy-0']);
  await act(async () => shown().onClose());
  expect(where()).toBe('/');
});
