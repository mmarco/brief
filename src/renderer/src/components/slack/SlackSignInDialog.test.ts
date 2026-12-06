// @vitest-environment jsdom
/** The Slack sign-in dialog's catalog steps (show-import-progress D7, specs/slack-workspace). */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SlackSignInDialog } from './SlackSignInDialog';
import type { SlackSignInEvent } from '../../../../shared/web/slack';
import type { CatalogProgress } from '../../../../shared/web/importProgress';
import { setBriefForTests } from '../../lib/brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement | undefined;
let root: Root | undefined;
afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.restoreAllMocks();
});
const q = <T extends Element = HTMLElement>(id: string): T | null =>
  container!.querySelector<T>(`[data-testid="${id}"]`);

function open(): {
  emit: (e: Omit<SlackSignInEvent, 'signInId'>) => void;
  onDone: ReturnType<typeof vi.fn>;
  onCancel: ReturnType<typeof vi.fn>;
} {
  const state: { cb: (e: SlackSignInEvent) => void } = { cb: () => undefined };
  setBriefForTests({
    onSlackSignIn: (cb: (e: SlackSignInEvent) => void) => {
      state.cb = cb;
      return () => undefined;
    },
  });
  vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValueOnce('attempt-1' as ReturnType<Crypto['randomUUID']>);
  const onDone = vi.fn(),
    onCancel = vi.fn();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root!.render(React.createElement(SlackSignInDialog, { onStart: vi.fn(), onCancel, onClose: vi.fn(), onDone })),
  );
  act(() => q<HTMLButtonElement>('slack-sign-in-start')!.click());
  const emit = (e: Omit<SlackSignInEvent, 'signInId'>): void => act(() => state.cb({ signInId: 'attempt-1', ...e }));
  emit({ state: 'verifying' });
  return { emit, onDone, onCancel };
}
const reading = (catalog?: CatalogProgress): Omit<SlackSignInEvent, 'signInId'> => ({
  state: 'reading-catalog',
  workspace: 'Acme',
  user: 'marco',
  ...(catalog ? { catalog } : {}),
});
const steps = () =>
  [...container!.querySelectorAll('[data-testid="slack-catalog-steps"] > li')].map((li) => ({
    state: li.getAttribute('data-state'),
    text: li.textContent,
  }));
const primaries = () => [...container!.querySelectorAll('.explainer-modal__primary')].map((b) => b.textContent);

it('keeps native credential labels, help and private values through the sign-in phases', () => {
  let emit: (event: SlackSignInEvent) => void = () => undefined;
  const onStart = vi.fn();
  setBriefForTests({
    onSlackSignIn: (callback: (event: SlackSignInEvent) => void) => {
      emit = callback;
      return () => undefined;
    },
  });
  vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValueOnce('attempt-1' as ReturnType<Crypto['randomUUID']>);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      React.createElement(SlackSignInDialog, {
        onStart,
        onCancel: vi.fn(),
        onClose: vi.fn(),
        onDone: vi.fn(),
      }),
    ),
  );
  const token = q<HTMLInputElement>('slack-sign-in-token')!;
  const cookie = q<HTMLInputElement>('slack-sign-in-cookie')!;
  expect(token.labels?.[0]?.textContent).toBe('Session token (xoxc-…)');
  expect(cookie.labels?.[0]?.textContent).toBe('The d cookie');
  expect(token.type).toBe('password');
  expect(cookie.type).toBe('password');
  expect(token.getAttribute('aria-describedby')?.split(/\s+/)).toContain('slack-sign-in-session-help');
  expect(onStart).not.toHaveBeenCalled();
  act(() => q<HTMLButtonElement>('slack-sign-in-start')!.click());
  act(() => emit({ signInId: 'attempt-1', state: 'opened' }));
  const link = q<HTMLInputElement>('slack-sign-in-link')!;
  expect(link.labels?.[0]?.textContent).toBe('Paste a sign-in link');
  expect(link.getAttribute('aria-describedby')?.split(/\s+/)).toContain('slack-sign-in-link-help');
  expect(link.type).toBe('url');
});

// Value: protects=the sign-in dialog lists the catalog read's steps with the helper's counts, says no messages are imported, and opens the picker only when the user chooses (specs/slack-workspace "Sign-in shows the catalog read as it happens"); fails_when=a count is invented or shown as 0, a step is out of order, the picker opens on its own, or a failed suggest search blocks the picker; why_new=new steps; seam=none
describe('SlackSignInDialog catalog steps', () => {
  it('Large workspace', () => {
    const d = open();
    d.emit(reading());
    expect(steps()).toEqual([
      { state: 'done', text: 'Signed in to AcmeAs marco' },
      { state: 'now', text: 'Finding your conversations' },
      { state: 'next', text: 'Checking what’s new' },
      { state: 'next', text: 'Picking suggestionsFrom your messages and mentions in the last year' },
    ]);
    expect(q('slack-sign-in-catalog')!.textContent).toBe(
      'No messages are imported yet. You choose what to import next.',
    );
    d.emit(reading({ phase: 'catalog', channels: 412, directMessages: 61 }));
    expect(steps()[1]).toEqual({ state: 'done', text: 'Finding your conversations412 channels · 61 direct messages' });
    expect(steps()[2]!.state).toBe('now');
    expect(q('slack-sign-in-cancel')).not.toBeNull();
  });

  it('Suggestions searching', () => {
    const d = open();
    d.emit(reading({ phase: 'counts', channels: 412, directMessages: 61, unread: 37 }));
    d.emit(
      reading({
        phase: 'suggest',
        channels: 412,
        directMessages: 61,
        unread: 37,
        suggestReachedAt: new Date(2026, 5, 7, 12).getTime(),
      }),
    );
    expect(steps().map((s) => s.state)).toEqual(['done', 'done', 'done', 'now']);
    expect(steps()[2]!.text).toBe('Checking what’s new37 with unread messages');
    expect(steps()[3]!.text).toBe(
      'Picking suggestionsFrom your messages and mentions in the last yearSearched back to Jun 7, 2026',
    );
  });

  it('Ready', () => {
    const d = open();
    d.emit(reading({ phase: 'done', channels: 412, directMessages: 61, unread: 37, suggested: 18 }));
    d.emit({ state: 'done', workspace: 'Acme', accountId: 'acc-1' });
    expect(steps().map((s) => s.state)).toEqual(['done', 'done', 'done', 'done']);
    expect(steps()[3]!.text).toContain('18 suggested conversations');
    expect(primaries()).toEqual(['Choose conversations']);
    expect(d.onDone).not.toHaveBeenCalled();
    act(() => q<HTMLButtonElement>('slack-sign-in-choose')!.click());
    expect(d.onDone).toHaveBeenCalledWith('acc-1', 'Acme');
  });

  it('Suggestion search fails', () => {
    const d = open();
    d.emit(reading({ phase: 'suggest', channels: 3, directMessages: 2, unread: 1, suggestFailed: 'failed' }));
    d.emit({ state: 'done', workspace: 'Acme', accountId: 'acc-1' });
    expect(steps()[3]!.state).toBe('failed');
    expect(q('slack-catalog-suggest-failure')!.className).toBe('settings-failure');
    expect(q('slack-catalog-suggest-failure')!.textContent).toBe('Brief could not search your messages');
    act(() => q<HTMLButtonElement>('slack-sign-in-choose')!.click());
    expect(d.onDone).toHaveBeenCalledWith('acc-1', 'Acme');
  });

  it('an offline suggestion search says Slack could not be reached', () => {
    const d = open();
    d.emit(reading({ phase: 'suggest', suggestFailed: 'offline' }));
    expect(q('slack-catalog-suggest-failure')!.textContent).toBe('Slack could not be reached');
  });

  it('a failed conversations read is marked failed with its reason, and the picker still opens', () => {
    const d = open();
    d.emit(reading({ phase: 'catalog', readFailed: { phase: 'catalog', reason: 'offline' } }));
    d.emit({ state: 'done', workspace: 'Acme', accountId: 'acc-1' });
    expect(steps().map((s) => s.state)).toEqual(['done', 'failed', 'next', 'next']);
    expect(q('slack-catalog-read-failure')!.textContent).toBe('Slack could not be reached');
    expect(q('slack-catalog-read-failure')!.className).toBe('settings-failure');
    expect(primaries()).toEqual(['Choose conversations']);
  });

  it('a failed check of what is new names Brief', () => {
    const d = open();
    d.emit(
      reading({ phase: 'counts', channels: 3, directMessages: 1, readFailed: { phase: 'counts', reason: 'failed' } }),
    );
    expect(steps().map((s) => s.state)).toEqual(['done', 'done', 'failed', 'next']);
    expect(q('slack-catalog-read-failure')!.textContent).toBe('Brief could not check what’s new');
  });

  it('Cancel during the catalog read', () => {
    const d = open();
    d.emit(reading({ phase: 'catalog', channels: 4, directMessages: 1 }));
    act(() => q<HTMLButtonElement>('slack-sign-in-cancel')!.click());
    expect(d.onCancel).toHaveBeenCalled();
  });

  it('an old helper with no counts shows steps without numbers', () => {
    const d = open();
    d.emit(reading());
    d.emit({ state: 'done', workspace: 'Acme', accountId: 'acc-1' });
    expect(steps().map((s) => s.state)).toEqual(['done', 'done', 'done', 'done']);
    expect(container!.querySelector('[data-testid="slack-catalog-steps"]')!.textContent).not.toMatch(/\d/);
    expect(primaries()).toEqual(['Choose conversations']);
  });
});
