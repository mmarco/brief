// @vitest-environment jsdom
// fix-chat-hidden-accounts: the account checkboxes show and save the accounts the user hid.
import { afterEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import type { ChatNavigationChoice, ChatNavigationState } from '../../../../shared/web/chat';
import { setBriefForTests } from '../../lib/brief.js';
import { ChatStateProvider } from '../../lib/chatState';
import { ChatSourcesPage } from './ChatSourcesPage';

vi.mock('../../components/chat/ChatSourceNotice', () => ({ ChatSourceNotice: () => null }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let host: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  setBriefForTests(null);
});

const summaries = [
  { accountId: 's1', source: 'slack', label: 'Acme', phase: 'connected' },
  { accountId: 's2', source: 'slack', label: 'Globex', phase: 'connected' },
  { accountId: 'w1', source: 'whatsapp', label: '+1 555 0100', phase: 'connected' },
];
async function mount(saved: ChatNavigationState, answer: (choice: ChatNavigationChoice) => ChatNavigationState) {
  const save = vi.fn(async (choice: ChatNavigationChoice) => answer(choice));
  setBriefForTests({
    chatNavigation: async () => saved,
    setChatNavigation: save,
    onChatCatalogChanged: () => () => {},
    onChatLocalChanged: () => () => {},
    onSourceDataChanged: () => () => {},
    onConnectorStatusChanged: () => () => {},
    inspectionSummaries: async () => summaries,
    chatReadJobs: async () => [],
    listConnectorStatus: async () => [],
    backgroundReads: { inspectionSummaries: async () => summaries, listConnectorStatus: async () => [] },
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/chat/sources'] },
        React.createElement(ChatStateProvider, null, React.createElement(ChatSourcesPage)),
      ),
    ),
  );
  await act(async () => {});
  return save;
}
const box = (label: string): HTMLInputElement =>
  [...host.querySelectorAll<HTMLLabelElement>('.chat-account-choice label')]
    .find((l) => l.textContent === label)!
    .querySelector('input')!;

it('ticks the shown accounts, and hides the account the user clears', async () => {
  const save = await mount(
    { mode: 'chat', sources: ['slack', 'whatsapp'], accountIds: ['s1', 'w1'], hiddenAccountIds: ['s2'] },
    (choice) => ({ ...choice, accountIds: [] }),
  );
  expect(box('Acme').checked).toBe(true);
  expect(box('Globex').checked).toBe(false);
  expect(box('+1 555 0100').checked).toBe(true);
  await act(async () => box('+1 555 0100').click());
  expect(save).toHaveBeenCalledWith({
    mode: 'chat',
    sources: ['slack', 'whatsapp'],
    hiddenAccountIds: ['s2', 'w1'],
  });
});
it('shows what main answers when the last shown account of a source is cleared', async () => {
  // Main deselects a source whose accounts are all hidden and drops their ids (D3).
  const save = await mount(
    { mode: 'chat', sources: ['slack', 'whatsapp'], accountIds: ['s1', 'w1'], hiddenAccountIds: ['s2'] },
    (choice) => ({ mode: choice.mode, sources: ['whatsapp'], accountIds: [], hiddenAccountIds: [] }),
  );
  await act(async () => box('Acme').click());
  expect(save).toHaveBeenCalledWith({
    mode: 'chat',
    sources: ['slack', 'whatsapp'],
    hiddenAccountIds: ['s2', 's1'],
  });
  expect(box('Acme').checked).toBe(false);
  expect(box('Globex').checked).toBe(false);
  expect(box('+1 555 0100').checked).toBe(true);
});
it('a tick on an account of a source that is not selected shows only that account', async () => {
  const save = await mount({ mode: 'chat', sources: ['whatsapp'], accountIds: [], hiddenAccountIds: [] }, (choice) => ({
    ...choice,
    accountIds: ['s2', 'w1'],
  }));
  await act(async () => box('Globex').click());
  expect(save).toHaveBeenCalledWith({
    mode: 'chat',
    sources: ['whatsapp', 'slack'],
    hiddenAccountIds: ['s1'],
  });
  expect(box('Globex').checked).toBe(true);
  expect(box('Acme').checked).toBe(false);
});
