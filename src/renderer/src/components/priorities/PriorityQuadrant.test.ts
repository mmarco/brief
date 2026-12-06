// @vitest-environment jsdom
// Value: protects=one quadrant (add-inbox-priorities task 5.2): its lines show in rank order, blank text adds nothing,
// a failed add keeps the typed text and shows the error;
// fails_when=lines follow the array order, a blank line is sent, a failed add clears the field or hides the error
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PriorityQuadrant, type PriorityQuadrantProps } from './PriorityQuadrant';
import type { Priority } from '../../../../shared/web/types/priorities';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const make = (id: string, rank: number, text: string): Priority => ({
  id,
  quadrant: 4,
  rank,
  text,
  textUpdatedAt: 1,
  todayMarkedAt: null,
  groupPosition: null,
});

let host: HTMLDivElement, root: Root;
let onAdd: ReturnType<typeof vi.fn>;

beforeEach(() => {
  onAdd = vi.fn(async () => ({ ok: true, priority: make('p9', 9, 'x') }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function render(extra: Partial<PriorityQuadrantProps> = {}): Promise<void> {
  const props: PriorityQuadrantProps = {
    quadrant: 4,
    priorities: [],
    onAdd: onAdd as PriorityQuadrantProps['onAdd'],
    onEditText: vi.fn() as PriorityQuadrantProps['onEditText'],
    onRemove: vi.fn() as PriorityQuadrantProps['onRemove'],
    ...extra,
  };
  await act(async () => root.render(React.createElement(PriorityQuadrant, props)));
}
const newLine = (): HTMLTextAreaElement =>
  host.querySelector<HTMLTextAreaElement>('textarea[aria-label="New priority in Neither"]')!;
async function type(input: HTMLTextAreaElement, value: string): Promise<void> {
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function enter(input: HTMLTextAreaElement): Promise<void> {
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  await act(async () => {});
}

it('shows its lines in rank order', async () => {
  await render({ priorities: [make('b', 1, 'Second'), make('c', 2, 'Third'), make('a', 0, 'First')] });
  expect([...host.querySelectorAll<HTMLTextAreaElement>('li textarea')].map((i) => i.value)).toEqual([
    'First',
    'Second',
    'Third',
  ]);
});

it('adds nothing for blank text', async () => {
  await render();
  await type(newLine(), '   ');
  await enter(newLine());
  expect(onAdd).not.toHaveBeenCalled();
});

it('keeps the typed text and shows a fixed sentence when the add fails', async () => {
  onAdd.mockResolvedValueOnce(null);
  await render();
  await type(newLine(), 'Spring conference talk');
  await enter(newLine());
  expect(newLine().value).toBe('Spring conference talk');
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Could not save. Try again.');
});

// Value: protects=a new text over 200 characters (a paste) is not cut in the field: main refuses it and the new line
// says why (fix round 1 of task 5.2); fails_when=the field cuts the text at 200 with no message
it('shows the too-long refusal for 201 characters and keeps the text', async () => {
  onAdd.mockResolvedValueOnce({ ok: false, reason: 'too-long' });
  await render();
  expect(newLine().hasAttribute('maxlength')).toBe(false);
  const long = 'y'.repeat(201);
  await type(newLine(), long);
  await enter(newLine());
  expect(onAdd).toHaveBeenCalledWith(4, long);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('A priority holds at most 200 characters.');
  expect(newLine().value).toBe(long);
});

// Value: protects=the drag handle of task 5.3: a drag starts only from a named handle before the text, never from the
// text field, and a failed move shows the fixed sentence; fails_when=the handle is missing or unnamed, the text field
// carries the drag listeners, or the move error is not announced
it('gives each line a move handle named after the priority, and leaves the text field out of the drag', async () => {
  await render({ priorities: [make('p1', 0, 'Rebuild the team wiki'), make('p2', 1, 'Spring conference talk')] });
  const lines = [...host.querySelectorAll('li')];
  expect(lines.map((li) => li.firstElementChild?.getAttribute('aria-label'))).toEqual([
    'Move Rebuild the team wiki',
    'Move Spring conference talk',
  ]);
  const handle = lines[0]!.firstElementChild!;
  expect(handle.tagName).toBe('BUTTON');
  expect(handle.getAttribute('aria-roledescription')).toBe('sortable');
  expect(lines[0]!.querySelector('textarea')?.hasAttribute('aria-roledescription')).toBe(false);
  expect(host.querySelectorAll('[role="alert"]')).toHaveLength(0);
});

it('shows "Could not save. Try again." when a move out of the quadrant failed', async () => {
  await render({ priorities: [make('p1', 0, 'Rebuild the team wiki')], moveFailed: true });
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Could not save. Try again.');
});

// Value: protects=review B-I4: after a saved Remove the focus goes to the next line's text in the quadrant, else the
// previous line's, else the quadrant's new line, and never takes a focus the user moved elsewhere; fails_when=the line
// unmounts on the re-read and the focus falls to the page body; why_new=final review
describe('the focus after Remove', () => {
  const three = [make('a', 0, 'First'), make('b', 1, 'Second'), make('c', 2, 'Third')];
  const lineText = (text: string) =>
    [...host.querySelectorAll<HTMLTextAreaElement>('li textarea')].find((input) => input.value === text)!;
  /** Activates Remove on the line `text` from the keyboard focus, then shows the re-read without that line. */
  async function removeAndReread(
    lines: Priority[],
    text: string,
    between: () => void = () => undefined,
  ): Promise<void> {
    const onRemove = vi.fn(async () => ({ ok: true }));
    await render({ priorities: lines, onRemove: onRemove as PriorityQuadrantProps['onRemove'] });
    const remove = host.querySelector<HTMLButtonElement>(`button[aria-label="Remove ${text}"]`)!;
    act(() => remove.focus());
    await act(async () => remove.click());
    between();
    await render({
      priorities: lines.filter((p) => p.text !== text),
      onRemove: onRemove as PriorityQuadrantProps['onRemove'],
    });
  }

  it('goes to the next line', async () => {
    await removeAndReread(three, 'First');
    expect(document.activeElement).toBe(lineText('Second'));
  });
  it('goes to the previous line when the last line goes', async () => {
    await removeAndReread(three, 'Third');
    expect(document.activeElement).toBe(lineText('Second'));
  });
  it('goes to the new line when the only line goes', async () => {
    await removeAndReread([make('a', 0, 'First')], 'First');
    expect(document.activeElement).toBe(newLine());
  });
  it('stays where the user moved it', async () => {
    const outside = document.createElement('button');
    document.body.append(outside);
    await removeAndReread(three, 'First', () => outside.focus());
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });
  it('stays on Remove when the remove does not save', async () => {
    const onRemove = vi.fn(async () => null);
    await render({ priorities: three, onRemove: onRemove as PriorityQuadrantProps['onRemove'] });
    const remove = host.querySelector<HTMLButtonElement>('button[aria-label="Remove First"]')!;
    act(() => remove.focus());
    await act(async () => remove.click());
    await render({ priorities: three, onRemove: onRemove as PriorityQuadrantProps['onRemove'] });
    expect(document.activeElement).toBe(remove);
  });
});
