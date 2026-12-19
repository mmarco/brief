// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxOutboxRow } from '../../../../shared/web/inboxConversations';
import { DraftsPanel } from './DraftsPanel';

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

const row = (draftId: string, source: InboxOutboxRow['source'], to: string, excerpt: string, timestamp: number) =>
  ({
    id: `draft:${draftId}`,
    kind: 'local-draft',
    source,
    accountId: `${source}-account`,
    recordId: null,
    draftId,
    to,
    subject: null,
    excerpt,
    timestamp,
    conversation: null,
  }) satisfies InboxOutboxRow;
const drafts = [
  row('older', 'whatsapp', 'Priya', 'See you at the station', Date.UTC(2026, 0, 2)),
  row('newest', 'slack', '#design', 'The new layout is ready', Date.UTC(2026, 0, 4)),
  row('middle', 'imessage', 'Sam', 'Call me back', Date.UTC(2026, 0, 3)),
];

function render(props: Partial<Parameters<typeof DraftsPanel>[0]> = {}) {
  const onChoose = vi.fn(),
    onClose = vi.fn();
  act(() =>
    root.render(React.createElement(DraftsPanel, { drafts, openDraftId: 'middle', onChoose, onClose, ...props })),
  );
  return { onChoose, onClose };
}
const rows = () => [...host.querySelectorAll<HTMLButtonElement>('.drafts-panel__row')];

it('lists the drafts newest first, each with its source, destination, time and text', () => {
  render();
  const panel = host.querySelector('aside[aria-label="Drafts"]')!;
  expect(panel.querySelector('h2')?.textContent).toBe('Drafts');
  expect(rows().map((item) => item.querySelector('.drafts-panel__to')?.textContent)).toEqual([
    '#design',
    'Sam',
    'Priya',
  ]);
  const first = rows()[0]!;
  expect(first.querySelector('[role="img"]')).not.toBeNull();
  expect(first.querySelector('.drafts-panel__text')?.textContent).toBe('The new layout is ready');
  expect(first.querySelector('time')?.textContent).not.toBe('');
});

it('marks the open draft', () => {
  render();
  expect(rows().map((item) => item.getAttribute('aria-current'))).toEqual([null, 'true', null]);
  expect(rows()[1]!.classList.contains('drafts-panel__row--open')).toBe(true);
});

it('reports the chosen draft and the close', () => {
  const { onChoose, onClose } = render();
  act(() => rows()[2]!.click());
  expect(onChoose).toHaveBeenCalledWith(drafts[0]);
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Close drafts"]')!.click());
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('says there are no drafts when the list is empty', () => {
  render({ drafts: [], openDraftId: null });
  expect(rows()).toHaveLength(0);
  expect(host.querySelector('aside')?.textContent).toContain('No drafts');
});

it('claims no empty list before the first read answers', () => {
  render({ drafts: null, openDraftId: null });
  expect(rows()).toHaveLength(0);
  expect(host.querySelector('aside')?.textContent).not.toContain('No drafts');
});
