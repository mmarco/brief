// @vitest-environment jsdom
// Value: protects=the new-day band (add-inbox-priorities task 5.4, spec "A new day asks to keep or reset"): one
// sentence, Keep and Reset as labelled buttons, one answer per click, no second answer while one is in flight or after
// a saved one, and a failed answer said in a fixed sentence; fails_when=a button is missing or unnamed, a click sends
// twice, the buttons stay active during a request, or a failed answer is silent
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PriorityDayPrompt, DAY_PROMPT_TEXT } from './PriorityDayPrompt';
import type { PrioritiesView, PriorityWriteResult } from '../../../../shared/web/types/priorities';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement, root: Root;
let onAnswer: ReturnType<typeof vi.fn>;

beforeEach(() => {
  onAnswer = vi.fn(async () => ({ ok: true }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

/** A view of main that still asks; each read gives a new object. */
const asking = (): PrioritiesView => ({ priorities: [], dayPrompt: true });
async function render(view: PrioritiesView = asking()): Promise<void> {
  await act(async () => root.render(React.createElement(PriorityDayPrompt, { onAnswer, view })));
}
const button = (name: string): HTMLButtonElement =>
  [...host.querySelectorAll('button')].find((b) => b.textContent === name)!;
/** A button that is off stays focusable: it says so with aria-disabled and sends nothing. */
const off = (name: string): boolean => button(name).getAttribute('aria-disabled') === 'true';

function deferred<T>(): { promise: Promise<T>; settle: (value: T) => void } {
  let settle!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (settle = resolve));
  return { promise, settle };
}

it('says one sentence, which names the group, with Keep and Reset', async () => {
  await render();
  const group = host.querySelector('[role="group"]')!;
  expect(DAY_PROMPT_TEXT).toBe('Earlier Today ticks and done counts are still set.');
  expect(host.querySelector('p')!.textContent).toBe('Earlier Today ticks and done counts are still set.');
  expect(group.getAttribute('aria-labelledby')).toBe(host.querySelector('p')!.id);
  expect(host.querySelectorAll('p')).toHaveLength(1);
  expect([...host.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Keep', 'Reset']);
  expect(onAnswer).not.toHaveBeenCalled();
});

it.each([
  ['Keep', 'keep'],
  ['Reset', 'reset'],
])('%s sends its answer once and keeps both buttons off while it waits and after it saved', async (name, choice) => {
  const answer = deferred<PriorityWriteResult | null>();
  onAnswer.mockReturnValueOnce(answer.promise);
  await render();
  await act(async () => button(name).click());
  expect(onAnswer).toHaveBeenCalledTimes(1);
  expect(onAnswer).toHaveBeenCalledWith(choice);
  expect(off('Keep')).toBe(true);
  expect(off('Reset')).toBe(true);
  await act(async () => button('Keep').click());
  await act(async () => button('Reset').click());
  expect(onAnswer).toHaveBeenCalledTimes(1);
  // Saved: the page takes the band away when the re-read says there is nothing to ask; until then nothing more sends.
  await act(async () => answer.settle({ ok: true }));
  expect(off('Keep')).toBe(true);
  expect(off('Reset')).toBe(true);
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it.each([
  ['fails', null],
  ['is refused', { ok: false, reason: 'not-found' }],
])('says so and offers both buttons again when the answer %s', async (_name, result) => {
  onAnswer.mockResolvedValueOnce(result);
  await render();
  await act(async () => button('Reset').click());
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Could not save. Try again.');
  expect(off('Keep')).toBe(false);
  expect(off('Reset')).toBe(false);
  await act(async () => button('Keep').click());
  expect(onAnswer).toHaveBeenLastCalledWith('keep');
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

// Value: protects=the band after a saved answer when a newer read still asks (fix round 1 of task 5.4);
// fails_when=the band stays with both buttons off for good
it('offers both buttons again when a newer read still asks after a saved answer', async () => {
  const answer = deferred<PriorityWriteResult | null>();
  onAnswer.mockReturnValueOnce(answer.promise);
  await render();
  await act(async () => button('Keep').click());
  // A read that lands while the answer is in flight is not newer than the answer.
  await render();
  expect(off('Keep')).toBe(true);
  await act(async () => answer.settle({ ok: true }));
  expect(off('Keep')).toBe(true);
  // The read after the saved answer still asks.
  await render();
  expect(off('Keep')).toBe(false);
  expect(off('Reset')).toBe(false);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  await act(async () => button('Reset').click());
  expect(onAnswer).toHaveBeenCalledTimes(2);
  expect(onAnswer).toHaveBeenLastCalledWith('reset');
});

// Value: protects=review B-fix 6: a focused Keep keeps the focus while its answer is in flight and after the answer
// fails; fails_when=the button turns `disabled` and the focus falls to the page body; why_new=final review
it('keeps the focus on the clicked button while the answer waits and after it fails', async () => {
  const answer = deferred<PriorityWriteResult | null>();
  onAnswer.mockReturnValueOnce(answer.promise);
  await render();
  act(() => button('Keep').focus());
  await act(async () => button('Keep').click());
  expect(off('Keep')).toBe(true);
  expect(button('Keep').disabled).toBe(false);
  expect(document.activeElement).toBe(button('Keep'));
  await act(async () => answer.settle(null));
  expect(off('Keep')).toBe(false);
  expect(document.activeElement).toBe(button('Keep'));
});

it('sends nothing when the band goes away with no choice', async () => {
  await render();
  act(() => root.unmount());
  root = createRoot(host);
  expect(onAnswer).not.toHaveBeenCalled();
});
