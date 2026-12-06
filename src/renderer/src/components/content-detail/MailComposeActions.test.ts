// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { setBriefForTests } from '../../lib/brief';
import { focusComposer } from '../../lib/composeRegistry';
import { answerSession, clearComposeSessionsForTests, focusRequested, openAnswer } from '../../lib/composeSessions';
import { ReaderReplyContext } from '../inbox/readerReplyContext';
import { MailComposeActions } from './MailComposeActions';

vi.mock('../compose/MailComposer', () => ({
  MailComposer: ({ target, autoFocus }: { target: { kind: string; recordId: string }; autoFocus: boolean }) =>
    React.createElement('div', {
      'data-composer': target.kind,
      'data-composer-key': `${target.kind}:${target.recordId}`,
      'data-autofocus': String(autoFocus),
    }),
}));
// The registry, as far as these tests need it: a mounted composer stub, or a key another host holds.
const elsewhere = vi.hoisted(() => new Set<string>());
vi.mock('../../lib/composeRegistry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/composeRegistry')>()),
  focusComposer: vi.fn(
    (key: string) => elsewhere.has(key) || document.querySelector(`[data-composer-key="${key}"]`) !== null,
  ),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
const account = { accountId: 'apple-account', address: 'me@example.test' };
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  clearComposeSessionsForTests();
  vi.mocked(focusComposer).mockClear();
  elsewhere.clear();
});
it('keeps unavailable Apple Mail actions disabled and explains the native validation gate', async () => {
  setBriefForTests({ composeAccounts: async () => [] });
  await act(async () => {
    root.render(React.createElement(MailComposeActions, { source: 'apple-mail', recordId: 'apple-1', account }));
  });
  const buttons = [...host.querySelectorAll('button')];
  expect(buttons).toHaveLength(3);
  expect(buttons.every((button) => button.disabled)).toBe(true);
  expect(host.textContent).toContain(
    'Apple Mail composition is unavailable until formatting and attachment validation passes.',
  );
});
it('allows Apple Mail actions when the main-owned catalog explicitly enables that account', async () => {
  setBriefForTests({ composeAccounts: async () => [{ ...account, provider: 'apple-mail' }] });
  await act(async () => {
    root.render(React.createElement(MailComposeActions, { source: 'apple-mail', recordId: 'apple-2', account }));
  });
  expect([...host.querySelectorAll('button')].every((button) => !button.disabled)).toBe(true);
});

// Value: protects=the toolbar Reply in a standalone detail opens the message's Reply composer with the cursor in it
// (improve-inbox-reply-composers task 5, email-compose "Toolbar Reply in a standalone detail"); fails_when=a kind
// opened after mount shows no composer, or opens it unfocused like a restored one; why_new=task 5.1; seam=MailComposer
it('opens and focuses a kind opened after mount', async () => {
  await act(async () => {
    root.render(React.createElement(MailComposeActions, { source: 'gmail', recordId: 'm1' }));
  });
  expect(host.querySelector('[data-composer]')).toBeNull();
  await act(async () => openAnswer('m1', 'reply'));
  const composers = host.querySelectorAll('[data-composer="reply"]');
  expect(composers).toHaveLength(1);
  expect(composers[0]?.getAttribute('data-autofocus')).toBe('true');
});

// Value: protects=one composer per target (email-compose "Toolbar Reply with its composer already open");
// fails_when=choosing Reply again mounts a second composer or leaves the open one unfocused; why_new=task 5.1;
// seam=composeRegistry.focusComposer
it('focuses an open composer instead of opening a second', async () => {
  await act(async () => {
    root.render(React.createElement(MailComposeActions, { source: 'gmail', recordId: 'm1' }));
  });
  await act(async () => openAnswer('m1', 'reply'));
  expect(vi.mocked(focusComposer).mock.results.map((r) => r.value)).toEqual([false]);
  await act(async () => openAnswer('m1', 'reply'));
  expect(focusComposer).toHaveBeenLastCalledWith('reply:m1');
  expect(vi.mocked(focusComposer).mock.results.at(-1)?.value).toBe(true);
  // The button below the body takes the same path.
  await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Reply')!.click());
  expect(vi.mocked(focusComposer).mock.results.at(-1)?.value).toBe(true);
  expect(host.querySelectorAll('[data-composer]')).toHaveLength(1);
});

// Value: protects=a composer restored on remount stays unfocused, but one chosen while its row was unmounted (a
// toolbar Reply on a collapsed reader row) takes focus when the row mounts; fails_when=either case is swapped;
// why_new=task 5.1; seam=MailComposer
it('focuses a kind chosen while no row was mounted, and restores the others unfocused', async () => {
  // Forward held a session before its row unmounted: it is restored. Reply was chosen while no row was mounted.
  openAnswer('m1', 'forward');
  answerSession('m1', 'forward', 'c1', 'G');
  openAnswer('m1', 'reply');
  await act(async () => {
    root.render(React.createElement(MailComposeActions, { source: 'gmail', recordId: 'm1' }));
  });
  expect(host.querySelector('[data-composer="forward"]')?.getAttribute('data-autofocus')).toBe('false');
  expect(host.querySelector('[data-composer="reply"]')?.getAttribute('data-autofocus')).toBe('true');
});

// Value: protects=one composer per target across hosts: the host that chose a kind another host already shows focuses
// that composer and mounts none (task 5 minor, carried to task 9); fails_when=a second composer mounts and opens a
// session only to yield; why_new=task 9 (the reader box is a new host); seam=composeRegistry.focusComposer
it('focuses a composer another host holds instead of mounting a second', async () => {
  elsewhere.add('reply:m1');
  await act(async () => {
    root.render(React.createElement(MailComposeActions, { source: 'gmail', recordId: 'm1' }));
  });
  await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Reply')!.click());
  expect(focusComposer).toHaveBeenCalledWith('reply:m1');
  expect(host.querySelector('[data-composer]')).toBeNull();
  // Focused somewhere: no composer that mounts later takes focus for this choice.
  expect(focusRequested('m1', 'reply')).toBe(false);
});

// Value: protects=a host that only focused its own composer clears the focus request, so a later remount cannot steal
// focus (task 5 minor, carried to task 9); fails_when=focus stays requested after a host focused the composer;
// why_new=task 9; seam=composeSessions focus flag
it('a host that focuses its composer for another host clears the focus request', async () => {
  await act(async () => {
    root.render(React.createElement(MailComposeActions, { source: 'gmail', recordId: 'm1' }));
  });
  await act(async () => openAnswer('m1', 'reply'));
  // Another host's control chose it: this host focuses the composer it shows.
  const outside = document.createElement('button');
  document.body.append(outside);
  await act(async () => openAnswer('m1', 'reply', outside));
  expect(vi.mocked(focusComposer).mock.results.at(-1)?.value).toBe(true);
  expect(focusRequested('m1', 'reply')).toBe(false);
  outside.remove();
});

// Value: protects="No compose buttons below the body in Inbox" (content-inspection): inside the shared reader the box
// offers Reply, Reply all and Forward; fails_when=the below-body buttons render under a ReaderReplyContext;
// why_new=improve-inbox-reply-composers task 9.1 (D5); seam=ReaderReplyContext
it('no Reply, Reply all or Forward below a body inside the reader', async () => {
  const reply = { setChatTarget: vi.fn(), setMailTarget: vi.fn(), focus: vi.fn() };
  openAnswer('m1', 'reply');
  await act(async () => {
    root.render(
      React.createElement(
        ReaderReplyContext.Provider,
        { value: reply },
        React.createElement(MailComposeActions, { source: 'gmail', recordId: 'm1' }),
      ),
    );
  });
  expect(host.querySelector('[role="group"][aria-label="Email actions"]')).toBeNull();
  expect(host.querySelectorAll('button')).toHaveLength(0);
  expect(host.querySelector('[data-composer]')).toBeNull();
});
