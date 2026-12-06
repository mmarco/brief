// @vitest-environment jsdom
import { CURRENT_SOURCE_STATUS } from '../../../shared/web/sourceLifecycle';
import { it, expect, vi, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SourceSearchPreview } from './SourceSearchPreview';
import type { RagHit } from '../../../shared/web/ragSearch';
import { brief, setBriefForTests } from '../lib/brief.js';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined, element: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  element?.remove();
});
const status = {
  accounts: [{ accountId: 'a', source: 'gmail' as const, documents: 3, chunks: 5, embedded: 2 }],
  indexing: true,
  semantic: 'ready' as const,
};
async function render(enabled: boolean) {
  setBriefForTests({
    sourceSearchPreviewEnabled: async () => enabled,
    sourceSearchStatus: vi.fn(async () => status),
    sourceSearch: vi.fn(async () => ({ hits: [], modeRequested: 'hybrid', modeUsed: 'hybrid', indexing: false })),
    cancelSourceSearch: vi.fn(async () => {}),
    sourceSearchRebuild: vi.fn(async () => status),
  });
  element = document.createElement('div');
  document.body.append(element);
  root = createRoot(element);
  await act(async () => {
    root!.render(React.createElement(MemoryRouter, null, React.createElement(SourceSearchPreview)));
  });
}
it('does not expose preview controls when main says production', async () => {
  await render(false);
  expect(element.textContent).toBe('');
  expect(brief().sourceSearchStatus).not.toHaveBeenCalled();
});
it('shows the mode switch, index counts and Rebuild in development', async () => {
  await render(true);
  expect(element.textContent).toContain('Rebuild index');
  expect(element.textContent).toContain('gmail: 3 records · 5 chunks · 2 embedded');
  expect([...element.querySelectorAll('option')].map((o) => o.value)).toEqual(['lexical', 'semantic', 'hybrid']);
});
it('preserves native Search submission and keeps Rebuild outside the query form', async () => {
  await render(true);
  const input = element.querySelector('input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'native submit');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const search = element.querySelector<HTMLButtonElement>('form button')!;
  expect(search.type).toBe('submit');
  await act(async () => search.click());
  expect(brief().sourceSearch).toHaveBeenCalledWith(
    { query: 'native submit', mode: 'hybrid', k: 50 },
    expect.any(String),
  );
  const rebuild = [...element.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent?.trim() === 'Rebuild index',
  )!;
  expect(rebuild.closest('form')).toBeNull();
});
it('keeps only the latest query result, shows how each hit matched, and clears results on edit', async () => {
  await render(true);
  const pending: Array<(value: unknown) => void> = [];
  const search = vi.fn((_request: unknown, _key?: string) => new Promise((resolve) => pending.push(resolve)));
  const cancel = vi.fn(async () => {});
  Object.assign(brief(), { sourceSearch: search, cancelSourceSearch: cancel });
  const input = element.querySelector('input')!,
    form = element.querySelector('form')!;
  const type = (value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  await act(async () => {
    type('first');
  });
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  await act(async () => {
    type('second');
  });
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(search).toHaveBeenCalledTimes(2);
  expect(search.mock.calls[1]?.[0]).toEqual({ query: 'second', mode: 'hybrid', k: 50 });
  const hit = (id: string): RagHit => ({
    recordId: id,
    accountId: 'a',
    source: 'gmail',
    kind: 'content',
    revision: 1,
    title: id,
    timestamp: 1,
    allDay: false,
    context: 'work',
    bodyStatus: 'ok',
    snippet: id,
    score: 0.0328,
    matchedBy: 'semantic+lexical',
    version: null,
    sourceStatus: CURRENT_SOURCE_STATUS,
  });
  await act(async () => {
    pending[1]!({ hits: [hit('new')], modeRequested: 'hybrid', modeUsed: 'hybrid', indexing: false });
  });
  await act(async () => {
    pending[0]!({ hits: [hit('old')], modeRequested: 'hybrid', modeUsed: 'hybrid', indexing: false });
  });
  expect(element.textContent).toContain('Matched by semantic+lexical · score 0.0328');
  expect(element.textContent).not.toContain('old');
  await act(async () => {
    type('edited');
  });
  expect(element.textContent).not.toContain('Matched by');
});
it('opens a Slack profile card hit as its Contact, as Search lists it', async () => {
  await render(true);
  const card: RagHit = {
    recordId: 'slack-profile',
    accountId: 'a',
    source: 'slack',
    kind: 'card',
    revision: 1,
    title: 'Ana Lopez',
    timestamp: null,
    allDay: false,
    context: 'work',
    bodyStatus: 'ok',
    snippet: 'Ana',
    score: 0.03,
    matchedBy: 'lexical',
    version: null,
    sourceStatus: CURRENT_SOURCE_STATUS,
  };
  Object.assign(brief(), {
    sourceSearch: vi.fn(async () => ({ hits: [card], modeRequested: 'hybrid', modeUsed: 'hybrid', indexing: false })),
    getContactForSourceCard: vi.fn(async () => 'contact-ana'),
  });
  const { Routes, Route } = await import('react-router-dom');
  act(() => root!.unmount());
  root = createRoot(element);
  await act(async () => {
    root!.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(
          Routes,
          null,
          React.createElement(Route, { path: '/', element: React.createElement(SourceSearchPreview) }),
          React.createElement(Route, {
            path: '/contact/:id',
            element: React.createElement('p', { 'data-testid': 'contact-page' }, 'contact'),
          }),
        ),
      ),
    );
  });
  const input = element.querySelector('input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'ana');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    element.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  const open = [...element.querySelectorAll('button')].find((b) => b.textContent === 'Ana Lopez')!;
  expect(element.querySelector('a[href="/content/slack-profile"]')).toBeNull();
  await act(async () => {
    open.click();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(brief().getContactForSourceCard).toHaveBeenCalledWith('slack-profile');
  expect(element.querySelector('[data-testid="contact-page"]')).not.toBeNull();
});
