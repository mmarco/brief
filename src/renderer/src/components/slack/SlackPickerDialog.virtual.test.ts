// @vitest-environment jsdom
/**
 * The channel picker virtualizes past 50 channels (CLAUDE.md: react-virtuoso
 * for any list over 50) and keeps its filter, labelled list and checkboxes.
 * jsdom has no layout, so the virtualizer is replaced by one that renders the
 * first rows through the picker's own List, Item and itemContent.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { SlackPicker, SlackPickerRow } from '../../../../shared/web/slack';
import { setBriefForTests } from '../../lib/brief.js';

const seen: Array<{ count: number }> = [];
vi.mock('react-virtuoso', async () => {
  const R = await import('react');
  type Props = {
    data: SlackPickerRow[];
    itemContent: (i: number, row: SlackPickerRow) => React.ReactNode;
    components: {
      List: React.ComponentType<{ children?: React.ReactNode }>;
      Item: React.ComponentType<{ item: SlackPickerRow; children?: React.ReactNode }>;
    };
  };
  return {
    Virtuoso: (props: Props) => {
      seen.push({ count: props.data.length });
      const { List, Item } = props.components;
      return R.createElement(
        'div',
        { 'data-testid': 'virtuoso' },
        R.createElement(
          List,
          null,
          props.data
            .slice(0, 10)
            .map((row, i) => R.createElement(Item, { key: row.conversationId, item: row }, props.itemContent(i, row))),
        ),
      );
    },
  };
});
const { SlackPickerDialog, VIRTUALIZE_AFTER } = await import('./SlackPickerDialog');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement | undefined, root: Root | undefined;
afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  seen.length = 0;
});
const q = <T extends Element = HTMLElement>(id: string): T | null =>
  container!.querySelector<T>(`[data-testid="${id}"]`);

const row = (i: number): SlackPickerRow => ({
  conversationId: `C${String(i).padStart(3, '0')}`,
  kind: 'channel',
  name: i % 2 ? `eng-${i}` : `ops-${i}`,
  starred: false,
  muted: false,
  archived: false,
  selected: false,
  suggested: i === 1,
  sectionName: null,
  memberCount: null,
  fromMe: 0,
  mentions: 0,
  score: 0,
});

async function show(count: number): Promise<void> {
  const picker: SlackPicker = {
    catalog: { state: 'ready', readAt: 1, failedAt: null },
    suggestions: { state: 'ready', readAt: 1 },
    windowDays: 365,
    rows: Array.from({ length: count }, (_, i) => row(i)),
  };
  setBriefForTests({ getSlackPicker: vi.fn(async () => picker), setSlackSelection: vi.fn() });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      React.createElement(SlackPickerDialog, {
        accountId: 'acc',
        workspace: 'Acme',
        onClose: vi.fn(),
        onSaved: vi.fn(),
      }),
    ),
  );
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

it('virtualizes past 50 channels as a labelled list of checkboxes, and the filter narrows it', async () => {
  await show(120);
  expect(q('virtuoso')).not.toBeNull();
  expect(seen.at(-1)).toEqual({ count: 120 });
  const list = container!.querySelector('[role="list"][aria-label="Channels"]')!;
  expect(list.querySelectorAll('[role="listitem"] input[type="checkbox"]')).toHaveLength(10);
  expect(q<HTMLInputElement>('slack-picker-C001')!.checked).toBe(true);
  act(() => q<HTMLInputElement>('slack-picker-C002')!.click());
  expect(q<HTMLInputElement>('slack-picker-C002')!.checked).toBe(true);
  const filter = q<HTMLInputElement>('slack-picker-filter')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(filter, 'eng-1');
    filter.dispatchEvent(new Event('input', { bubbles: true }));
  });
  // eng-1, eng-11 … eng-19 and eng-101 … eng-119 (odd numbers only): 1 + 5 + 10 = 16, under 50, so a plain list.
  expect(q('virtuoso')).toBeNull();
  expect(container!.querySelectorAll('ul.slack-picker__list li')).toHaveLength(16);
});

it('keeps a plain list up to 50 channels', async () => {
  await show(VIRTUALIZE_AFTER);
  expect(q('virtuoso')).toBeNull();
  expect(container!.querySelectorAll('ul.slack-picker__list li')).toHaveLength(VIRTUALIZE_AFTER);
});
