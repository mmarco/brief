// @vitest-environment jsdom
/**
 * Mail attachments as one row of chips (unify-inbox-reader-headers D4; content-inspection "Mail attachments are one
 * row of chips"; manuscript-design-system "Mail attachment actions preserve source availability").
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MailAttachment } from '../../../../shared/web/sourceInspection';
import { MailAttachments } from './MailDetail';
import { TooltipProvider } from '../ui/tooltip';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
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

const file = (over: Partial<MailAttachment> = {}): MailAttachment =>
  ({
    id: 'file-a',
    filename: 'Quarterly plan.txt',
    mimeType: 'text/plain',
    size: 430_000,
    bytes: 430_000,
    state: 'downloaded',
    error: null,
    ...over,
  }) as MailAttachment;

async function mount(attachments: MailAttachment[], enabled = true): Promise<ReturnType<typeof vi.fn>> {
  const onAttachment = vi.fn();
  await act(async () =>
    root.render(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(MailAttachments, { attachments, enabled, onAttachment }),
      ),
    ),
  );
  return onAttachment;
}
const chip = (id = 'file-a') => host.querySelector<HTMLLIElement>(`li[data-attachment-id="${id}"]`)!;
const named = (name: string, within: ParentNode = host) =>
  [...within.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.getAttribute('aria-label') === name);
const described = (element: Element) =>
  (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent)
    .join(' ');

// Value: protects=the row has no visible heading, is named Attachments, and each chip keeps the stored ID and takes
// focus for Knowledge's attachment focus; fails_when=the heading returns, a chip loses its ID or cannot take focus;
// why_new=the list was rows under an Attachments heading.
it('draws one named row of focusable chips with no heading, MIME type or byte count', async () => {
  await mount([file(), file({ id: 'file-b', filename: 'image001.png', state: 'not-downloaded', size: 8046 })]);
  const region = host.querySelector('section.mail-attachment-chips')!;
  expect(region.getAttribute('aria-label')).toBe('Attachments');
  expect(host.querySelector('h2')).toBeNull();
  expect(host.querySelectorAll('li[data-attachment-id]')).toHaveLength(2);
  expect(chip().tabIndex).toBe(-1);
  expect(host.textContent).not.toContain('text/plain');
  expect(host.textContent).not.toContain('bytes');
  expect(chip().querySelector('.mail-attachment-chip__size')?.textContent).toBe('420 KB');
});

// Value: protects=a ready chip's filename keeps its action, and Reveal and Save a copy are text items of its menu that
// address this file's stored ID once; fails_when=an action is missing, unnamed or dispatches for another file, or the
// chip dispatches on mount or focus; why_new=the actions were text buttons beside each filename.
it('ready: the filename reveals, and the menu holds Reveal and Save a copy for this file', async () => {
  const onAttachment = await mount([file()]);
  expect(onAttachment).not.toHaveBeenCalled();
  const name = chip().querySelector<HTMLButtonElement>('button.reader-attachment.mail-attachment-chip__name')!;
  expect(name.textContent).toBe('Quarterly plan.txt');
  expect(name.title).toBe('Quarterly plan.txt');
  name.focus();
  expect(onAttachment).not.toHaveBeenCalled();
  await act(async () => name.click());
  expect(onAttachment.mock.calls).toEqual([['file-a', 'reveal']]);
  onAttachment.mockClear();
  const menu = named('File actions', chip())!;
  expect(described(menu)).toContain('Quarterly plan.txt');
  await act(async () =>
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })),
  );
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  expect(items.map((item) => item.textContent)).toEqual(['Reveal in Finder', 'Save a copy']);
  await act(async () => items[1]!.click());
  expect(onAttachment.mock.calls).toEqual([['file-a', 'save-copy']]);
});

// Value: protects=a file that is not ready has no filename button, says why, and offers the one recovery its state and
// account allow; fails_when=a not-ready filename looks enabled, the explanation is lost, or a disabled recovery
// dispatches; why_new=the state and explanation were two text lines under each row.
it.each([
  ['not-downloaded', 'x', 'Retry download', 'retry', 'Not downloaded. Download this attachment in Mail, then Retry.'],
  ['failed', null, 'Retry download', 'retry', 'Download failed.'],
  ['missing', null, 'Retry download', 'retry', 'File missing.'],
  ['cancelled', null, 'Retry download', 'retry', 'Download cancelled.'],
  ['pending', null, 'Cancel download', 'cancel', 'Waiting to download.'],
  ['downloading', null, 'Cancel download', 'cancel', 'Downloading.'],
] as const)('%s: offers %s and explains the state', async (state, error, label, action, explanation) => {
  const onAttachment = await mount([file({ state, error } as Partial<MailAttachment>)]);
  expect(chip().classList.contains('mail-attachment-chip--pending')).toBe(true);
  expect(chip().querySelector('button.mail-attachment-chip__name')).toBeNull();
  expect(chip().querySelector('.mail-attachment-chip__name')?.textContent).toBe('Quarterly plan.txt');
  const button = named(label, chip())!;
  expect(described(button)).toContain('Quarterly plan.txt');
  expect(described(button)).toContain(explanation);
  button.focus();
  expect(onAttachment).not.toHaveBeenCalled();
  await act(async () => button.click());
  expect(onAttachment.mock.calls).toEqual([['file-a', action]]);
  expect(host.querySelector('[role="status"]')?.textContent ?? null).toBe(
    state === 'downloading' ? 'Downloading…' : null,
  );
});

it('a disconnected account names Reconnect to retry, disabled, and dispatches nothing', async () => {
  const onAttachment = await mount([file({ state: 'failed' } as Partial<MailAttachment>)], false);
  const button = named('Reconnect to retry', chip())!;
  expect(button.disabled).toBe(true);
  await act(async () => button.click());
  expect(onAttachment).not.toHaveBeenCalled();
});

it('shows no size when none is recorded, and bytes below 1 KB as B', async () => {
  await mount([file({ size: null, bytes: null }), file({ id: 'file-b', size: 20, bytes: 20 })]);
  expect(chip().querySelector('.mail-attachment-chip__size')).toBeNull();
  expect(chip('file-b').querySelector('.mail-attachment-chip__size')?.textContent).toBe('20 B');
});

it('draws nothing for a message with no attachments', async () => {
  await mount([]);
  expect(host.querySelector('.mail-attachment-chips')).toBeNull();
});
