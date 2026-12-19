// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import type { ContactInteraction } from '../../../../shared/web/types.js';
import type { ConversationPages } from '../../lib/useConversationPages.js';
import type { ConversationEntry } from '../../lib/conversationLayout.js';
import { ConversationSection, type ConversationSectionHandle } from './ConversationSection.js';

const seen: Array<{ firstItemIndex: number; initial: unknown; count: number }> = [];
const renderedProvenance = new Set<string>();
const scrolls: unknown[] = [];
vi.mock('react-virtuoso', async () => {
  const R = await import('react');
  return {
    Virtuoso: R.forwardRef<
      unknown,
      {
        data: ConversationEntry[];
        firstItemIndex: number;
        initialTopMostItemIndex: unknown;
        itemContent: (index: number, entry: ConversationEntry) => React.ReactElement<{ entry: ConversationEntry }>;
      }
    >((props, ref) => {
      R.useImperativeHandle(ref, () => ({ scrollToIndex: (location: unknown) => scrolls.push(location) }));
      seen.push({
        firstItemIndex: props.firstItemIndex,
        initial: props.initialTopMostItemIndex,
        count: props.data.length,
      });
      for (const [index, entry] of props.data.entries()) {
        const row = props.itemContent(index, entry).props.entry;
        if (row.type === 'record' && row.provenanceStart) renderedProvenance.add(row.row.recordId);
      }
      return R.createElement(
        'div',
        null,
        ...props.data
          .filter((entry) => entry.type === 'record')
          .map((entry) =>
            R.createElement(
              'div',
              { key: entry.row!.recordId, 'data-row-id': entry.row!.recordId, tabIndex: -1 },
              entry.row!.recordId === 'r4' ? null : R.createElement('a', { href: '#body' }, 'Body'),
              entry.row!.recordId === 'r4'
                ? null
                : R.createElement(
                    'p',
                    { className: 'contact-conversation__footer' },
                    R.createElement('a', { href: '#record' }, entry.row!.recordId),
                  ),
            ),
          ),
      );
    }),
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  seen.length = 0;
  renderedProvenance.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const row = (n: number): ContactInteraction => ({
  recordId: `r${n}`,
  accountId: 'a',
  source: 'gmail',
  timestamp: Date.parse('2026-09-29T12:00:00Z') + n,
  allDay: false,
  title: `t${n}`,
  preview: '',
  parties: [],
  sender: { kind: 'contact', name: 'Ana', identity: 'a' },
  excerpt: '',
  excerptTruncated: false,
  bodyStatus: 'ok',
  bodyFormat: 'text',
  conversation: null,
  event: null,
  attachments: { coverage: 'complete', attachments: [] },
});
const pages = (rows: ContactInteraction[]): ConversationPages => ({
  rows,
  cursors: [null],
  loaded: true,
  error: null,
  hasOlder: true,
  loadingOlder: false,
  olderError: null,
  added: 0,
  loadOlder: () => undefined,
  retry: () => undefined,
  refresh: () => undefined,
});
const render = (
  rows: ContactInteraction[],
  sectionRef?: React.Ref<ConversationSectionHandle>,
  initialRecord?: string,
) =>
  act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(ConversationSection, {
          ref: sectionRef,
          pages: pages(rows),
          counts: { gmail: 10 },
          total: 10,
          filter: null,
          onFilter: () => undefined,
          onRange: () => undefined,
          initialRecord,
          context: {
            contactName: 'Ana',
            avatarUri: null,
            thumbnails: new Map(),
            onOpen: () => undefined,
            expansion: { isExpanded: () => false, full: () => undefined, toggle: () => undefined },
          },
          clock: { now: Date.parse('2026-09-29T15:00:00Z'), timeZone: 'UTC' },
        }),
      ),
    ),
  );

it('shows provenance again at a restored record inside the same source conversation', async () => {
  const rows = [4, 3].map((id) => ({ ...row(id), conversationKey: 'thread', conversationLabel: 'The email thread' }));
  await render(rows, undefined, 'r4');
  expect(renderedProvenance).toEqual(new Set(['r3', 'r4']));
});

it('restores the record activator after Back while preserving later user focus changes', async () => {
  const section = React.createRef<ConversationSectionHandle>();
  await render([row(3)], section);
  const back = document.createElement('button');
  back.className = 'navigation-history__button';
  document.body.append(back);
  back.focus();
  await act(async () => {
    expect(section.current?.scrollToRecord('r3', true, 12)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 90));
  });
  expect(document.activeElement?.textContent).toBe('r3');
  await act(async () => {
    section.current?.scrollToRecord('r3', true, 12);
    const other = document.createElement('button');
    other.textContent = 'Manual choice';
    document.body.append(other);
    other.focus();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(document.activeElement).toBe(other);
    other.remove();
  });
  back.remove();
});

it('stops putting a restored record back once the user scrolls the conversation', async () => {
  const section = React.createRef<ConversationSectionHandle>();
  await render([row(4), row(3)], section);
  const back = document.createElement('button');
  back.className = 'navigation-history__button';
  document.body.append(back);
  back.focus();
  await act(async () => {
    expect(section.current?.scrollToRecord('r3', true, 12)).toBe(true);
    // The user scrolls at once: the virtual list unmounts the restored row, and focus falls back to the page.
    host.querySelector('[data-row-id="r3"]')!.remove();
    back.blur();
    host.querySelector('#contact-history-panel')!.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
    scrolls.length = 0;
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  expect(scrolls).toEqual([]);
  back.remove();
});

it('restores focus to a row inside a provenance block when that row has no link', async () => {
  const section = React.createRef<ConversationSectionHandle>();
  await render([row(4), row(3)], section);
  const back = document.createElement('button');
  back.className = 'navigation-history__button';
  document.body.append(back);
  back.focus();
  await act(async () => {
    expect(section.current?.scrollToRecord('r4', true)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 90));
  });
  expect(document.activeElement).toBe(host.querySelector('[data-row-id="r4"]'));
  back.remove();
});

it('opens at the last entry and counts down the first index by what Load older adds above, so the view does not move', async () => {
  await render([row(3), row(2)]);
  expect(seen.at(-1)).toMatchObject({ initial: { index: 'LAST', align: 'end' }, count: 3 });
  const opened = seen.at(-1)!.firstItemIndex;
  // Two older records join above on the same day: two more entries before the old first record.
  const before = seen.length;
  await render([row(3), row(2), row(1), row(0)]);
  await act(async () => {});
  expect(seen.at(-1)!.firstItemIndex).toBe(opened - 2);
  // The list never sees the longer data with the old first index, even for one render.
  expect(seen.slice(before).filter((s) => s.count === 5 && s.firstItemIndex !== opened - 2)).toEqual([]);
});

it('names the history for assistive technology without a visible heading and shows the scoped All count', async () => {
  await render([row(1)]);
  const section = host.querySelector('section.contact-conversation');
  expect(section?.getAttribute('aria-label')).toBe('Conversation history');
  expect(host.querySelector('.contact-conversation__header h2')).toBeNull();
  expect(host.querySelector('[role="tab"]')?.textContent).toContain('All');
  expect(host.querySelector('[role="tab"]')?.textContent).toContain('10');
});

// Value: protects=Back keeps the reading position; fails_when=the list's start location follows initialRecord after
// the parent clears it, so Virtuoso, which reads it only when it first measures rows, opens on the newest row instead;
// why_new=contact-conversation Back e2e left the restored record off screen.
it('keeps the restored start location when Back clears the initial record before the list measures', async () => {
  const rows = [row(1), row(2), row(3)];
  await render(rows, undefined, 'r1');
  const restored = seen[seen.length - 1]!.initial;
  expect(restored).toMatchObject({ align: 'center' });
  await render(rows, undefined, undefined);
  expect(seen[seen.length - 1]!.initial).toEqual(restored);
});
