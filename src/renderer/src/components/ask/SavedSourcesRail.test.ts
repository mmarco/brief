// @vitest-environment jsdom
import { expect, it } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import type { ChatView, ContextItem } from '../../../../shared/web/types';
import { SavedSourcesRail } from './SavedSourcesRail';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// Value: protects=each saved source keeps its own number (its place on the branch) on every page of the rail; fails_when=the number restarts at 1 on page 2 or is off by one; why_new=AskPage.render.test.ts checks only a one-item rail's number; seam=none
it('pages every saved copy on this branch and labels removed/snippet sources', async () => {
  const items = Array.from({ length: 12 }, (_, i) => ({
    id: `copy-${i}`,
    messageId: 'answer',
    chatId: 'chat',
    sourceRemoved: i === 0,
    sentAs: i === 0 ? 'snippet' : 'whole',
    entry: {
      title: `Source ${i}`,
      source: 'gmail',
      bodyMd: `# Saved **evidence** [${i}](https://example.com) <img src="https://remote.test">`,
    },
  })) as unknown as ContextItem[];
  items.push({
    ...items[0]!,
    id: 'other',
    messageId: 'other-branch',
    entry: { ...items[0]!.entry, title: 'Other branch' },
  });
  const chat = { chat: { id: 'chat', headMessageId: 'answer' }, messages: [{ id: 'answer' }], items } as ChatView;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const render = async (value: ChatView) =>
    act(async () =>
      root.render(React.createElement(MemoryRouter, null, React.createElement(SavedSourcesRail, { chat: value }))),
    );
  try {
    await render(chat);
    expect(host.querySelectorAll('li')).toHaveLength(5);
    expect(host.textContent).toContain('1–5 of 12');
    expect(host.textContent).toContain('Snippet only');
    expect(host.textContent).toContain('Saved evidence 0');
    expect(
      host.querySelectorAll('.brief-sources__excerpt button,.brief-sources__excerpt a,.brief-sources__excerpt img'),
    ).toHaveLength(0);
    expect(host.querySelector('.brief-sources__excerpt')?.textContent).not.toContain('https://');
    expect(host.textContent).toContain('Current source removed');
    expect(host.querySelector('a')?.getAttribute('href')).toBe('/ask/chat/sources/copy-0');
    expect(host.textContent).not.toContain('Other branch');
    const next = () => host.querySelector<HTMLButtonElement>('button[aria-label="Next sources"]')!;
    const numbers = () => [...host.querySelectorAll('.brief-sources__number')].map((n) => n.textContent);
    expect(numbers()).toEqual(['1', '2', '3', '4', '5']);
    act(() => next().click());
    expect(host.textContent).toContain('6–10 of 12');
    expect(numbers()).toEqual(['6', '7', '8', '9', '10']);
    act(() => next().click());
    expect(host.textContent).toContain('11–12 of 12');
    expect(numbers()).toEqual(['11', '12']);
    expect(next().disabled).toBe(true);
    await render({
      ...chat,
      chat: { ...chat.chat, headMessageId: 'other-branch' },
      messages: [{ id: 'other-branch' }] as ChatView['messages'],
    });
    expect(host.textContent).toContain('Other branch');
    expect(host.textContent).toContain('1–1 of 1');
    expect(host.textContent).not.toContain('Source 11');
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it('reads a copy like a search result: the sender of a message and where it lived, or source and date for an older copy (search-ask-together)', async () => {
  const at = new Date(2025, 8, 24).getTime();
  const entry = (over: Record<string, unknown>) => ({
    title: null,
    source: 'imessage',
    bodyMd: 'can we lock the budget',
    timestamp: at,
    ...over,
  });
  const items = [
    {
      id: 'new',
      messageId: 'answer',
      chatId: 'chat',
      sourceRemoved: false,
      sentAs: 'snippet',
      entry: entry({
        place: {
          sender: { self: false, name: 'Dev Patel' },
          where: { kind: 'group', name: 'Lisbon Offsite Crew', firstNames: [], members: 6 },
          people: null,
        },
      }),
    },
    {
      id: 'old',
      messageId: 'answer',
      chatId: 'chat',
      sourceRemoved: false,
      sentAs: 'whole',
      entry: entry({ source: 'gmail', title: 'Re: budget v3' }),
    },
  ] as unknown as ContextItem[];
  const chat = { chat: { id: 'chat', headMessageId: 'answer' }, messages: [{ id: 'answer' }], items } as ChatView;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(React.createElement(MemoryRouter, null, React.createElement(SavedSourcesRail, { chat }))),
    );
    const [first, second] = [...host.querySelectorAll('li')];
    expect(first?.querySelector('a')?.textContent).toBe('Dev Patel');
    expect(first?.querySelector('.brief-sources__meta')?.textContent).toBe(
      'Messages › Lisbon Offsite Crew · Sep 24, 2025 · Snippet only',
    );
    expect(second?.querySelector('a')?.textContent).toBe('Re: budget v3');
    expect(second?.querySelector('.brief-sources__meta')?.textContent).toBe('Gmail · Sep 24, 2025 · Whole record');
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

// Value: protects=a purged saved copy keeps its number and says Deleted from Brief with no title, excerpt or link,
// and a Deleted at source copy is labelled; fails_when=retained fields or a saved-copy link survive a purge; seam=none
it('keeps a purged copy’s number with only Deleted from Brief, and labels a copy deleted at source', async () => {
  const items = [
    {
      id: 'kept',
      messageId: 'answer',
      chatId: 'chat',
      sourceRemoved: true,
      sentAs: 'whole',
      lifecycle: 'deleted-at-source',
      entry: { title: 'Historical subject', source: 'gmail', bodyMd: 'historical words' },
    },
    {
      id: 'gone',
      messageId: 'answer',
      chatId: 'chat',
      sourceRemoved: true,
      sentAs: 'whole',
      lifecycle: 'deleted-from-brief',
      entry: { title: null, source: 'gmail', bodyMd: '' },
    },
  ] as unknown as ContextItem[];
  const chat = { chat: { id: 'chat', headMessageId: 'answer' }, messages: [{ id: 'answer' }], items } as ChatView;
  const host = document.createElement('div');
  const root = createRoot(host);
  await act(async () =>
    root.render(React.createElement(MemoryRouter, null, React.createElement(SavedSourcesRail, { chat }))),
  );
  const [kept, gone] = [...host.querySelectorAll('li')];
  expect(kept!.textContent).toContain('Deleted at source');
  expect(kept!.textContent).not.toContain('Current source removed');
  expect(gone!.textContent).toContain('Deleted from Brief');
  expect(gone!.textContent).toContain('2');
  expect(gone!.querySelector('a')).toBeNull();
  await act(async () => root.unmount());
});
