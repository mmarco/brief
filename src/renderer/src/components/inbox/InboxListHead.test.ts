// @vitest-environment jsdom
/** The Inbox list head's Small line (complete-uat-ws02-inbox-unread-attention D8, REV-34). */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { InboxListHead, InboxListTitle } from './InboxListHead';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const render = (props: React.ComponentProps<typeof InboxListHead>) =>
  act(async () =>
    root.render(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(InboxListTitle, { view: props.view, headingRef: null }),
        React.createElement(InboxListHead, props),
      ),
    ),
  );
const scope = () => host.querySelector('.brief-inbox__list-scope')?.textContent;

it('omits the Unread explanation and its container in both modes', async () => {
  for (const mode of ['prioritized', 'standard'] as const) {
    await render({ view: 'unread', mode, choiceLabel: 'All sources', conversations: 2, messages: 5 });
    expect(host.querySelector('[data-testid="inbox-list-summary"]')).toBeNull();
  }
});

// Value: protects=the scope wording and the mode belong to Unread only; fails_when=Starred (or All) gains the Unread
// preamble or a mode it does not apply; why_new=REV-34
it('keeps the Starred scope and omits the routine All scope', async () => {
  await render({ view: 'starred', mode: 'standard', choiceLabel: 'All sources', conversations: 4 });
  expect(scope()).toBe('All sources · 4 conversations');
  await render({ view: 'all', mode: 'prioritized', choiceLabel: 'Gmail', messages: 9 });
  expect(scope()).toBeUndefined();
});

it('renders the focusable list heading without a compose action', async () => {
  const headingRef = React.createRef<HTMLHeadingElement>();
  await act(async () =>
    root.render(
      React.createElement(InboxListTitle, {
        view: 'all',
        headingRef,
      }),
    ),
  );
  const line = host.querySelector('[data-testid="inbox-list-title-line"]')!;
  expect(headingRef.current).toBe(line.firstElementChild);
  expect(headingRef.current?.tabIndex).toBe(-1);
  expect(line.querySelector('button')).toBeNull();
});

// Value: protects=the list title is Inbox in every state of All's Unread and Starred filters, and the other views keep
// their names (inbox-filters "The list title SHALL be Inbox in every state of All"); fails_when=Unread or Starred
// titles the list as a view of its own, or Threads or Drafts & Sent lose their title;
// why_new=move-unread-starred-to-filters 3.4
it('titles All Inbox with Unread or Starred on, and keeps the other view titles', async () => {
  for (const [view, title] of [
    ['all', 'Inbox'],
    ['unread', 'Inbox'],
    ['starred', 'Inbox'],
    ['threads', 'Threads'],
    ['drafts', 'Drafts & Sent'],
    ['sent', 'Drafts & Sent'],
  ] as const) {
    await act(async () => root.render(React.createElement(InboxListTitle, { view, headingRef: null })));
    expect(host.querySelector('h1')?.textContent).toBe(title);
  }
});
