// @vitest-environment jsdom
// Value: protects=one priority line (add-inbox-priorities task 5.2): Enter saves the edit, Escape restores the saved
// text, Remove is named after the priority, a refusal shows beside the line, and the leading slot renders what the
// sortable list passes; fails_when=Enter does not save, Escape keeps the typed text, Remove has a generic name, a
// refusal is silent, or the slot is dropped
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PriorityLine, type PriorityLineProps } from './PriorityLine';
import type { Priority, PriorityWriteResult } from '../../../../shared/web/types/priorities';

type SetToday = NonNullable<PriorityLineProps['onSetToday']>;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PRIORITY: Priority = {
  id: 'p1',
  quadrant: 1,
  rank: 0,
  text: 'Ship the release',
  textUpdatedAt: 1,
  todayMarkedAt: null,
  groupPosition: null,
};

let host: HTMLDivElement, root: Root;
let onEditText: ReturnType<typeof vi.fn>, onRemove: ReturnType<typeof vi.fn>;

beforeEach(() => {
  onEditText = vi.fn(async (_id: string, text: string) => ({ ok: true, priority: { ...PRIORITY, text } }));
  onRemove = vi.fn(async () => ({ ok: true }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function render(extra: Partial<PriorityLineProps> = {}): Promise<HTMLTextAreaElement> {
  const props: PriorityLineProps = {
    priority: PRIORITY,
    quadrantTitle: 'Urgent and important',
    onEditText: onEditText as PriorityLineProps['onEditText'],
    onRemove: onRemove as PriorityLineProps['onRemove'],
    ...extra,
  };
  await act(async () => root.render(React.createElement('ul', null, React.createElement(PriorityLine, props))));
  return host.querySelector('textarea')!;
}
async function type(input: HTMLTextAreaElement, value: string): Promise<void> {
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function press(input: HTMLTextAreaElement, key: string): Promise<void> {
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
  await act(async () => {});
}

it('saves the edit on Enter', async () => {
  const input = await render();
  expect(input.getAttribute('aria-label')).toBe('Priority in Urgent and important');
  await type(input, '  Ship the release on Friday ');
  await press(input, 'Enter');
  expect(onEditText).toHaveBeenCalledTimes(1);
  expect(onEditText).toHaveBeenCalledWith('p1', 'Ship the release on Friday');
  expect(input.value).toBe('Ship the release on Friday');
  // Enter keeps the focus in the field, and leaving it afterwards with the same text saves nothing more.
  expect(document.activeElement).toBe(input);
  await act(async () => input.blur());
  expect(onEditText).toHaveBeenCalledTimes(1);
});

it('restores the saved text on Escape and saves nothing when the field is left', async () => {
  const input = await render();
  await type(input, 'Something else');
  await press(input, 'Escape');
  expect(input.value).toBe('Ship the release');
  await act(async () => input.blur());
  expect(onEditText).not.toHaveBeenCalled();
});

it('names Remove after the priority and removes it', async () => {
  await render();
  const remove = host.querySelector<HTMLButtonElement>('button')!;
  expect(remove.getAttribute('aria-label')).toBe('Remove Ship the release');
  await act(async () => remove.click());
  expect(onRemove).toHaveBeenCalledWith('p1');
});

it('shows a refusal beside the line, announced, and keeps the typed text', async () => {
  onEditText.mockResolvedValueOnce({ ok: false, reason: 'not-found' });
  const input = await render();
  await type(input, 'Ship it');
  await press(input, 'Enter');
  const alert = host.querySelector('[role="alert"]');
  expect(alert?.textContent).toBe('This priority no longer exists.');
  expect(input.getAttribute('aria-describedby')).toBe(alert?.id);
  expect(input.value).toBe('Ship it');
  await type(input, 'Ship it now');
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

// Value: protects=a text over 200 characters (a paste) is not cut in the field: main refuses it and the line says why
// (fix round 1 of task 5.2); fails_when=the field cuts the text at 200 with no message
it('shows the too-long refusal for 201 characters and keeps the text', async () => {
  onEditText.mockResolvedValueOnce({ ok: false, reason: 'too-long' });
  const input = await render();
  expect(input.hasAttribute('maxlength')).toBe(false);
  const long = 'x'.repeat(201);
  await type(input, long);
  await press(input, 'Enter');
  expect(onEditText).toHaveBeenCalledWith('p1', long);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('A priority holds at most 200 characters.');
  expect(input.value).toBe(long);
});

it('renders the leading slot only when given', async () => {
  await render();
  expect(host.querySelector('[data-testid="lead"]')).toBeNull();
  await render({ leading: React.createElement('span', { 'data-testid': 'lead' }) });
  const line = host.querySelector('li')!;
  expect(line.firstElementChild?.getAttribute('data-testid')).toBe('lead');
});

/** A promise and the function that settles it, so a test can act while a write is in flight. */
function deferred<T>(): { promise: Promise<T>; settle: (value: T) => void } {
  let settle!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (settle = resolve));
  return { promise, settle };
}

// Value: protects=what the user types while an edit is in flight (review of task 5.2); fails_when=the late answer of
// the earlier edit replaces the newer typed text or shows a notice about text the user already changed, or the newer
// text is not sent exactly once when the user leaves the field
it('keeps the newer typed text when the answer of an earlier edit arrives late, and sends it once on leave', async () => {
  const saved = deferred<unknown>();
  onEditText.mockReturnValueOnce(saved.promise);
  const input = await render();
  await type(input, 'Ship the release on Friday');
  await press(input, 'Enter');
  await type(input, 'Ship the release on Monday');
  await act(async () => saved.settle({ ok: true, priority: { ...PRIORITY, text: 'Ship the release on Friday' } }));
  expect(input.value).toBe('Ship the release on Monday');
  expect(host.querySelector('[role="alert"]')).toBeNull();

  await act(async () => input.blur());
  expect(onEditText).toHaveBeenCalledTimes(2);
  expect(onEditText).toHaveBeenNthCalledWith(2, 'p1', 'Ship the release on Monday');
});

it('keeps the newer typed text and shows no notice when an earlier edit fails late', async () => {
  const failed = deferred<unknown>();
  onEditText.mockReturnValueOnce(failed.promise);
  const input = await render();
  await type(input, 'Ship the release on Monday');
  await press(input, 'Enter');
  await type(input, 'Ship the release on Tuesday');
  await act(async () => failed.settle(null));
  expect(input.value).toBe('Ship the release on Tuesday');
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

// Value: protects=Escape while an edit is in flight (fix round 1 of task 5.4): Escape shows the saved text, and the
// saved text is what the answer establishes; fails_when=the field keeps the old text after the edit saved, so the next
// blur sends the old text and silently reverts the saved edit, or a failed edit is not said
it('shows the text the in-flight edit saved after Escape, and the next blur sends nothing', async () => {
  const saved = deferred<unknown>();
  onEditText.mockReturnValueOnce(saved.promise);
  const input = await render();
  await type(input, 'Ship the release on Friday');
  await press(input, 'Enter');
  await press(input, 'Escape');
  expect(input.value).toBe('Ship the release');
  await act(async () => saved.settle({ ok: true, priority: { ...PRIORITY, text: 'Ship the release on Friday' } }));
  expect(input.value).toBe('Ship the release on Friday');
  expect(host.querySelector('[role="alert"]')).toBeNull();
  // The blur comes before the re-read, and again after it: neither sends a text.
  await act(async () => input.blur());
  await render({ priority: { ...PRIORITY, text: 'Ship the release on Friday' } });
  expect(input.value).toBe('Ship the release on Friday');
  await act(async () => input.focus());
  await act(async () => input.blur());
  expect(onEditText).toHaveBeenCalledTimes(1);
});

it('shows the saved text and says so when the in-flight edit fails after Escape', async () => {
  const failed = deferred<unknown>();
  onEditText.mockReturnValueOnce(failed.promise);
  const input = await render();
  await type(input, 'Ship the release on Friday');
  await press(input, 'Enter');
  await press(input, 'Escape');
  await act(async () => failed.settle(null));
  expect(input.value).toBe('Ship the release');
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Could not save. Try again.');
  await act(async () => input.blur());
  expect(onEditText).toHaveBeenCalledTimes(1);
});

it('keeps what the user typed after Escape when the in-flight edit answers', async () => {
  const saved = deferred<unknown>();
  onEditText.mockReturnValueOnce(saved.promise);
  const input = await render();
  await type(input, 'Ship the release on Friday');
  await press(input, 'Enter');
  await press(input, 'Escape');
  await type(input, 'Ship the release on Monday');
  await act(async () => saved.settle({ ok: true, priority: { ...PRIORITY, text: 'Ship the release on Friday' } }));
  expect(input.value).toBe('Ship the release on Monday');
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

// Value: protects=the answer of an in-flight edit when a re-read brings another saved text meanwhile (fix round 1 of
// task 5.4); fails_when=the re-read makes the line drop the answer, so a failed save is silent, or the field shows a
// text that is not the last saved one
it('says a failed save and shows the newest saved text when a re-read lands during the edit', async () => {
  const failed = deferred<unknown>();
  onEditText.mockReturnValueOnce(failed.promise);
  const input = await render();
  await type(input, 'Ship the release on Friday');
  await press(input, 'Enter');
  await render({ priority: { ...PRIORITY, text: 'Ship the release this week' } });
  await act(async () => failed.settle(null));
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Could not save. Try again.');
  expect(input.value).toBe('Ship the release this week');
});

// Value: protects=a refused edit followed by a new saved text from a re-read (review of task 5.2); fails_when=leaving
// the field compares the typed text with the old sent text and sends nothing, although the saved text changed
it('sends the typed text again when a re-read brings a different saved text after a refusal', async () => {
  onEditText.mockResolvedValueOnce({ ok: false, reason: 'not-found' });
  const input = await render();
  await type(input, 'Ship it');
  await press(input, 'Enter');
  expect(onEditText).toHaveBeenCalledTimes(1);
  // Another window saves a new text while the refused text stays in the field (the user still has the focus).
  await render({ priority: { ...PRIORITY, text: 'Ship the release this week' } });
  expect(input.value).toBe('Ship it');
  await act(async () => input.blur());
  expect(onEditText).toHaveBeenCalledTimes(2);
  expect(onEditText).toHaveBeenLastCalledWith('p1', 'Ship it');
});

// Value: protects=the Today mark on a line (spec "The user marks priorities for today"); fails_when=the mark is not a
// checkbox named after the priority, does not show the saved state, does not send the change, or a failed write shows
// a mark that is not saved or no message
it('shows the Today mark as a checkbox named after the priority and sends a change', async () => {
  const onSetToday = vi.fn<SetToday>(async () => ({ ok: true }));
  await render({ onSetToday });
  const mark = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(mark.getAttribute('aria-label')).toBe('Today: Ship the release');
  expect(mark.checked).toBe(false);
  // The mark is the line's last control, after Remove.
  expect(host.querySelector('li')!.lastElementChild?.contains(mark)).toBe(true);
  await act(async () => mark.click());
  expect(onSetToday).toHaveBeenCalledWith('p1', true);
  // Nothing shows as set until the saved state says so.
  expect(mark.checked).toBe(false);

  await render({ onSetToday, priority: { ...PRIORITY, todayMarkedAt: 7 } });
  expect(mark.checked).toBe(true);
  await act(async () => mark.click());
  expect(onSetToday).toHaveBeenLastCalledWith('p1', false);
});

// Value: protects=one Today request per intent (fix round 1 of task 5.4); fails_when=a second click while a request
// is in flight sends a second request, or a saved change is followed by a failure sentence
it('sends one Today request while one is in flight', async () => {
  const answer = deferred<PriorityWriteResult | null>();
  const onSetToday = vi.fn<SetToday>().mockReturnValueOnce(answer.promise).mockResolvedValue({ ok: true });
  await render({ onSetToday });
  const mark = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  await act(async () => mark.click());
  await act(async () => mark.click());
  expect(onSetToday).toHaveBeenCalledTimes(1);
  await act(async () => answer.settle({ ok: true }));
  expect(host.querySelector('[role="alert"]')).toBeNull();
  await act(async () => mark.click());
  expect(onSetToday).toHaveBeenCalledTimes(2);
});

it('draws no Today mark when the line is not given onSetToday', async () => {
  await render();
  expect(host.querySelector('input[type="checkbox"]')).toBeNull();
});

it.each<[string, PriorityWriteResult | null]>([
  ['fails', null],
  ['is refused', { ok: false, reason: 'not-found' }],
])('keeps the saved Today mark and says so when the write %s', async (_name, answer) => {
  const onSetToday = vi.fn<SetToday>(async () => answer);
  await render({ onSetToday });
  const mark = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  await act(async () => mark.click());
  expect(mark.checked).toBe(false);
  const alert = host.querySelector('[role="alert"]');
  expect(alert?.textContent).toBe('Could not save. Try again.');
  expect(mark.getAttribute('aria-describedby')).toBe(alert?.id);
  // The next saved change clears the sentence.
  onSetToday.mockResolvedValueOnce({ ok: true });
  await act(async () => mark.click());
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(mark.hasAttribute('aria-describedby')).toBe(false);
});

// Value: protects=the props a sortable list uses to place a line during a move (task 5.3); fails_when=the line's
// element, its transform or its held state does not reach the li
it('passes the sortable list its element, style and held state', async () => {
  const lineRef = vi.fn();
  await render({ lineRef, style: { transform: 'translate3d(0px, 44px, 0)' }, dragging: true });
  const line = host.querySelector('li')!;
  expect(lineRef).toHaveBeenCalledWith(line);
  expect(line.style.transform).toBe('translate3d(0px, 44px, 0)');
  expect(line.classList.contains('brief-priorities__line--dragging')).toBe(true);
  await render();
  expect(host.querySelector('li')!.classList.contains('brief-priorities__line--dragging')).toBe(false);
});
