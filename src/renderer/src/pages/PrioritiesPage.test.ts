// @vitest-environment jsdom
// Value: protects=the Priorities page's quadrants (add-inbox-priorities task 5.2, spec "The user writes priorities as
// free text"): one test per scenario, through the real hook against a fake bridge that stores like main does (a saved
// write announces a `priorities` change, and the page re-reads); fails_when=a line is not added last, an edit or a
// removal does not reach the store, empty text removes a priority, the limit or a failed save is not shown, or a failed
// edit leaves unsaved text on the page
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { setBriefForTests } from '../lib/brief.js';
import { PrioritiesPage } from './PrioritiesPage';
import type { InboxLocalChange } from '../../../shared/web/inboxConversations';
import type { Priority, PriorityMatchingStatus, PriorityQuadrant } from '../../../shared/web/types/priorities';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement, root: Root;
let store: Priority[];
/** What main answers for the new-day prompt: true until the prompt is answered. */
let dayPrompt: boolean;
let api: Record<string, ReturnType<typeof vi.fn>>;
let sequence = 0;
let inboxChanged: ((change: InboxLocalChange) => void) | undefined;
/** What main answers for the matcher status, and its event; kept out of `api` so the call lists stay as they were. */
let matchingStatus: PriorityMatchingStatus;
let matchingReport: ((status: PriorityMatchingStatus) => void) | undefined;

const make = (
  id: string,
  quadrant: PriorityQuadrant,
  rank: number,
  text: string,
  todayMarkedAt: number | null = null,
) => ({ id, quadrant, rank, text, textUpdatedAt: 1, todayMarkedAt, groupPosition: null }) satisfies Priority;
const announce = (): void => inboxChanged?.({ sequence: ++sequence, kind: 'priorities', accountIds: [] });
const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await act(async () => {});
};

beforeEach(() => {
  store = [];
  dayPrompt = false;
  inboxChanged = undefined;
  matchingStatus = { state: 'idle' };
  matchingReport = undefined;
  api = {
    listPriorities: vi.fn(async () => ({ priorities: store.map((p) => ({ ...p })), dayPrompt })),
    addPriority: vi.fn(async ({ quadrant, text }: { quadrant: PriorityQuadrant; text: string }) => {
      const rank = store.filter((p) => p.quadrant === quadrant).length;
      const priority = make(`p${store.length + 1}`, quadrant, rank, text);
      store.push(priority);
      queueMicrotask(announce);
      return { ok: true, priority };
    }),
    editPriorityText: vi.fn(async ({ id, text }: { id: string; text: string }) => {
      const priority = store.find((p) => p.id === id)!;
      priority.text = text;
      queueMicrotask(announce);
      return { ok: true, priority };
    }),
    removePriority: vi.fn(async ({ id }: { id: string }) => {
      const gone = store.find((p) => p.id === id)!;
      store = store.filter((p) => p.id !== id);
      for (const p of store) if (p.quadrant === gone.quadrant && p.rank > gone.rank) p.rank -= 1;
      queueMicrotask(announce);
      return { ok: true };
    }),
    // Like main's movePriority: take the priority out, insert it at `index` of the target, keep ranks 0..n-1.
    movePriority: vi.fn(async ({ id, to }: { id: string; to: { quadrant: PriorityQuadrant; index: number } }) => {
      const moving = store.find((p) => p.id === id);
      if (!moving) return { ok: false, reason: 'not-found' };
      const inQuadrant = (q: PriorityQuadrant): Priority[] =>
        store.filter((p) => p.quadrant === q && p.id !== id).sort((a, b) => a.rank - b.rank);
      const source = inQuadrant(moving.quadrant);
      const target = moving.quadrant === to.quadrant ? source : inQuadrant(to.quadrant);
      target.splice(Math.min(to.index, target.length), 0, moving);
      moving.quadrant = to.quadrant;
      source.forEach((p, rank) => (p.rank = rank));
      target.forEach((p, rank) => (p.rank = rank));
      queueMicrotask(announce);
      return { ok: true };
    }),
    // Like main: a mark change, a clear and a prompt answer touch only the marks (and main's done counts), then announce.
    setPriorityToday: vi.fn(async ({ id, marked }: { id: string; marked: boolean }) => {
      const priority = store.find((p) => p.id === id);
      if (!priority) return { ok: false, reason: 'not-found' };
      priority.todayMarkedAt = marked ? 100 : null;
      queueMicrotask(announce);
      return { ok: true };
    }),
    clearPriorityTodayMarks: vi.fn(async () => {
      for (const p of store) p.todayMarkedAt = null;
      queueMicrotask(announce);
      return { ok: true };
    }),
    answerPriorityDayPrompt: vi.fn(async ({ choice }: { choice: 'keep' | 'reset' }) => {
      if (choice === 'reset') for (const p of store) p.todayMarkedAt = null;
      dayPrompt = false;
      queueMicrotask(announce);
      return { ok: true };
    }),
  };
  setBriefForTests({
    ...api,
    onInboxLocalChanged: (cb: (change: InboxLocalChange) => void) => ((inboxChanged = cb), () => {}),
    getPriorityMatchingStatus: async () => matchingStatus,
    onPriorityMatchingStatus: (cb: (status: PriorityMatchingStatus) => void) => ((matchingReport = cb), () => {}),
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setBriefForTests(null);
});

const mount = async (): Promise<void> => {
  await act(async () => root.render(React.createElement(PrioritiesPage)));
  await flush();
};
function quadrant(title: string): HTMLElement {
  const found = [...host.querySelectorAll('section')].find((s) => s.querySelector('h2')?.textContent === title);
  if (!found) throw new Error(`no quadrant ${title}`);
  return found;
}
const lineInputs = (title: string): HTMLTextAreaElement[] => [
  ...quadrant(title).querySelectorAll<HTMLTextAreaElement>('li textarea'),
];
const lineTexts = (title: string): string[] => lineInputs(title).map((input) => input.value);
const newLine = (title: string): HTMLTextAreaElement =>
  quadrant(title).querySelector<HTMLTextAreaElement>(`textarea[aria-label="New priority in ${title}"]`)!;
const alertIn = (title: string): string | undefined =>
  quadrant(title).querySelector('[role="alert"]')?.textContent ?? undefined;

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
  await flush();
}
async function leave(input: HTMLTextAreaElement): Promise<void> {
  await act(async () => input.blur());
  await flush();
}

it('shows the 4 quadrants in order with their titles, subtitles and an empty line each', async () => {
  await mount();
  const sections = [...host.querySelectorAll('section')];
  expect(sections.map((s) => [s.querySelector('h2')?.textContent, s.querySelector('p')?.textContent])).toEqual([
    ['Urgent and important', 'Do these.'],
    ['Important and not urgent', 'Build toward these.'],
    ['Urgent and not important', 'Keep off my desk.'],
    ['Neither', 'Someday.'],
  ]);
  for (const s of sections) {
    expect(s.querySelectorAll('li')).toHaveLength(0);
    expect(s.querySelector<HTMLTextAreaElement>('textarea[aria-label^="New priority in"]')?.value).toBe('');
  }
});

it('Add', async () => {
  store = [make('p1', 2, 0, 'Hire a platform lead')];
  await mount();
  const input = newLine('Important and not urgent');
  await type(input, 'Define pricing increments');
  await press(input, 'Enter');

  expect(api.addPriority).toHaveBeenCalledWith({ quadrant: 2, text: 'Define pricing increments' });
  expect(lineTexts('Important and not urgent')).toEqual(['Hire a platform lead', 'Define pricing increments']);
  expect(newLine('Important and not urgent').value).toBe('');
  expect(document.activeElement).toBe(newLine('Important and not urgent'));
  expect(store.map((p) => p.text)).toEqual(['Hire a platform lead', 'Define pricing increments']);
});

// Value: protects=an empty quadrant shows its new line as a whole line (handle for the eye, Today mark), and a line
// added with that mark set is saved with a Today mark; a quadrant with lines keeps the plain new line;
// fails_when=the empty quadrant shows no handle or no Today mark, the mark is not saved, or the plain new line
// gets a mark
it('an empty quadrant has a ready line with a handle and a Today mark', async () => {
  store = [make('p1', 2, 0, 'Hire a platform lead')];
  await mount();
  const ready = newLine('Urgent and important').closest('.brief-priorities__line')!;
  expect(quadrant('Urgent and important').getAttribute('data-empty')).toBe('true');
  expect(ready.querySelector('.brief-priorities__handle-space .brief-icon')).not.toBeNull();
  const today = ready.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(today.getAttribute('aria-label')).toBe('Today: new priority in Urgent and important');
  const plain = newLine('Important and not urgent').closest('.brief-priorities__line')!;
  expect(quadrant('Important and not urgent').getAttribute('data-empty')).toBeNull();
  expect(plain.querySelector('.brief-priorities__handle-space .brief-icon')).toBeNull();
  expect(plain.querySelector('input[type="checkbox"]')).toBeNull();

  await act(async () => today.click());
  const input = newLine('Urgent and important');
  await type(input, 'Ship the release');
  await press(input, 'Enter');
  expect(api.addPriority).toHaveBeenCalledWith({ quadrant: 1, text: 'Ship the release' });
  expect(api.setPriorityToday).toHaveBeenCalledWith({ id: 'p2', marked: true });
});

// Value: protects=Remove carries the class that shows it only on hover or focus (priorities.css); fails_when=the
// class is dropped and Remove shows on every line again
it('Remove has the class that hides it until its line has the pointer or the focus', async () => {
  store = [make('p1', 1, 0, 'Ship the release')];
  await mount();
  const remove = host.querySelector('button[aria-label="Remove Ship the release"]')!;
  expect(remove.classList.contains('brief-priorities__remove')).toBe(true);
});

it('Edit', async () => {
  store = [make('p1', 1, 0, 'Ship the release'), make('p2', 1, 1, 'Hire a designer', 5)];
  await mount();
  const input = lineInputs('Urgent and important')[1]!;
  await type(input, 'Hire a product designer');
  await leave(input);

  expect(api.editPriorityText).toHaveBeenCalledWith({ id: 'p2', text: 'Hire a product designer' });
  expect(api.movePriority).not.toHaveBeenCalled();
  expect(api.setPriorityToday).not.toHaveBeenCalled();
  expect(lineTexts('Urgent and important')).toEqual(['Ship the release', 'Hire a product designer']);
  expect(store.find((p) => p.id === 'p2')).toMatchObject({ quadrant: 1, rank: 1, todayMarkedAt: 5 });
});

it('Empty text', async () => {
  store = [make('p1', 3, 0, 'Exec update goes out every Friday')];
  await mount();
  const input = lineInputs('Urgent and not important')[0]!;
  await type(input, '   ');
  await leave(input);

  expect(input.value).toBe('Exec update goes out every Friday');
  expect(api.editPriorityText).not.toHaveBeenCalled();
  expect(api.removePriority).not.toHaveBeenCalled();
  expect(lineTexts('Urgent and not important')).toEqual(['Exec update goes out every Friday']);
});

it('Remove', async () => {
  store = [make('p1', 1, 0, 'Ship the release'), make('p2', 1, 1, 'Hire a designer'), make('p3', 1, 2, 'Fix billing')];
  await mount();
  const remove = quadrant('Urgent and important').querySelector<HTMLButtonElement>(
    'button[aria-label="Remove Ship the release"]',
  )!;
  await act(async () => remove.click());
  await flush();

  expect(api.removePriority).toHaveBeenCalledWith({ id: 'p1' });
  expect(lineTexts('Urgent and important')).toEqual(['Hire a designer', 'Fix billing']);
});

// Value: protects=review B-I4 at the page: a keyboard Remove keeps the focus in the quadrant after the re-read takes the
// line away; fails_when=the focus falls to the page body; why_new=final review
it('Remove from the keyboard moves the focus to the next line', async () => {
  store = [make('p1', 1, 0, 'Ship the release'), make('p2', 1, 1, 'Hire a designer')];
  await mount();
  const remove = quadrant('Urgent and important').querySelector<HTMLButtonElement>(
    'button[aria-label="Remove Ship the release"]',
  )!;
  act(() => remove.focus());
  await act(async () => remove.click());
  await flush();
  expect(lineTexts('Urgent and important')).toEqual(['Hire a designer']);
  expect(document.activeElement).toBe(lineInputs('Urgent and important')[0]);
});

// Value: protects=review B-M4: a first read that fails says so in plain words with Retry, and Retry reads again; no
// technical error text shows; fails_when=the line shows the raw error or offers no way to read again; why_new=final
// review
it('a first read that fails offers Retry and shows no error text', async () => {
  store = [make('p1', 1, 0, 'Ship the release')];
  api.listPriorities!.mockRejectedValueOnce(
    new Error("Error invoking remote method 'brief:listPriorities': reader-offline"),
  );
  await mount();
  const alert = host.querySelector<HTMLElement>('[data-testid="priorities-read-error"]')!;
  expect(alert.getAttribute('role')).toBe('alert');
  expect(alert.textContent).toBe('Could not read your priorities. Retry');
  await act(async () => alert.querySelector('button')!.click());
  await flush();
  expect(api.listPriorities).toHaveBeenCalledTimes(2);
  expect(host.querySelector('[data-testid="priorities-read-error"]')).toBeNull();
  expect(lineTexts('Urgent and important')).toEqual(['Ship the release']);
});

it('Limit', async () => {
  store = Array.from({ length: 20 }, (_, i) => make(`p${i + 1}`, 4, i, `Someday item ${i + 1}`));
  api.addPriority!.mockResolvedValueOnce({ ok: false, reason: 'limit' });
  await mount();
  const input = newLine('Neither');
  await type(input, 'One more thing');
  await press(input, 'Enter');

  expect(lineInputs('Neither')).toHaveLength(20);
  expect(alertIn('Neither')).toContain('20');
  expect(alertIn('Neither')).toMatch(/limit/i);
  expect(input.getAttribute('aria-describedby')).toBe(quadrant('Neither').querySelector('[role="alert"]')!.id);
  expect(newLine('Neither').value).toBe('One more thing');
});

it('Save fails', async () => {
  store = [make('p1', 2, 0, 'Two deep-work blocks a day')];
  api.editPriorityText!.mockRejectedValueOnce(new Error('database-locked'));
  await mount();
  const input = lineInputs('Important and not urgent')[0]!;
  await type(input, 'Three deep-work blocks a day');
  await leave(input);

  expect(alertIn('Important and not urgent')).toBe('Could not save. Try again.');
  expect(input.value).toBe('Two deep-work blocks a day');
  expect(lineTexts('Important and not urgent')).toEqual(['Two deep-work blocks a day']);
  expect(store[0]!.text).toBe('Two deep-work blocks a day');
  // The sentence was set when the save failed: a later successful read, which clears the hook's error, keeps it.
  await act(async () => announce());
  await flush();
  expect(alertIn('Important and not urgent')).toBe('Could not save. Try again.');
});

// Value: protects=a failed add keeps the last saved list, shows the error and keeps the typed text in the new line so
// the user can try again (spec "The user writes priorities as free text": a failed save leaves the last saved state);
// fails_when=a line appears that was not saved, the error is hidden, or the typed text is lost
it('Save fails for an add', async () => {
  store = [make('p1', 4, 0, 'Rebuild the team wiki')];
  api.addPriority!.mockRejectedValueOnce(new Error('database-locked'));
  await mount();
  const input = newLine('Neither');
  await type(input, 'Spring conference talk');
  await press(input, 'Enter');

  expect(lineTexts('Neither')).toEqual(['Rebuild the team wiki']);
  expect(alertIn('Neither')).toBe('Could not save. Try again.');
  expect(newLine('Neither').value).toBe('Spring conference talk');
  expect(store.map((p) => p.text)).toEqual(['Rebuild the team wiki']);
});

it('marks the two not important quadrants as the quiet row', async () => {
  await mount();
  expect(
    [...host.querySelectorAll('section')].map((s) => s.classList.contains('brief-priorities__quadrant--quiet')),
  ).toEqual([false, false, true, true]);
});

// Value: protects=a re-read of the priorities (a write from another window, or a matching batch) while the user types
// keeps what the user typed in a line and in the new line (fix round 1 of task 5.2); fails_when=a re-read puts the saved
// text back into a field the user is typing in, or empties the new line
it('keeps the typed text in a line and in the new line when the priorities are read again', async () => {
  store = [make('p1', 1, 0, 'Ship the release')];
  await mount();
  // The new line first: moving the focus out of a line saves it, so the line keeps the focus while the read happens.
  await type(newLine('Urgent and important'), 'Hire a designer');
  const line = lineInputs('Urgent and important')[0]!;
  await type(line, 'Ship the release on Friday');
  // Another window saves a new text for the same priority while the user types.
  store[0]!.text = 'Ship the release this week';
  await act(async () => announce());
  await flush();
  expect(api.listPriorities).toHaveBeenCalledTimes(2);
  expect(api.editPriorityText).not.toHaveBeenCalled();
  expect(lineInputs('Urgent and important')[0]!.value).toBe('Ship the release on Friday');
  expect(newLine('Urgent and important').value).toBe('Hire a designer');
});

// ---------------------------------------------------------------------------------------------------------------------
// Moves (task 5.3, spec "The user moves and ranks priorities"). jsdom has no layout, so these tests give the page a
// fixed one: the quadrants in a 2 by 2 grid, each line 44px tall under its quadrant head, and the open part of a
// quadrant as tall as its lines plus the new line. As in the app, the open part starts at its 1px top rule, so it
// starts 1px above its first line. dnd-kit's own sensors then run on that layout: the pointer sensor
// for a drag, and the keyboard sensor with the sortable keyboard coordinates for the keyboard moves.

const LINE = 44;
const RULE = 1;
/** The one-column layout under 900px: the quadrants stack in page order, each 300px tall. */
let stacked = false;
function layoutRect(element: Element): DOMRect {
  const section = element.closest('section[data-quadrant]');
  if (!section) return new DOMRect(0, 0, 0, 0);
  const q = Number(section.getAttribute('data-quadrant'));
  const x = stacked ? 0 : ((q - 1) % 2) * 500;
  const y = stacked ? (q - 1) * 310 : Math.floor((q - 1) / 2) * 350;
  const lines = [...section.querySelectorAll('li')];
  if (element === section) return new DOMRect(x, y, 480, stacked ? 300 : 340);
  if (element.classList.contains('brief-priorities__lines')) {
    return new DOMRect(x + 10, y + 60, 460, RULE + (lines.length + 1) * LINE);
  }
  const li = element.closest('li');
  if (!li) return new DOMRect(0, 0, 0, 0);
  const top = y + 60 + RULE + lines.indexOf(li) * LINE;
  return element === li ? new DOMRect(x + 10, top, 460, LINE) : new DOMRect(x + 14, top + 6, 32, 32);
}

describe('moves', () => {
  beforeEach(() => {
    stacked = false;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return layoutRect(this);
    });
    Element.prototype.scrollIntoView ??= () => {};
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const handle = (text: string): HTMLButtonElement => {
    const found = host.querySelector<HTMLButtonElement>(`button[aria-label="Move ${text}"]`);
    if (!found) throw new Error(`no handle for ${text}`);
    return found;
  };
  const liveRegion = (): string =>
    document.querySelector('[id^="DndLiveRegion"][role="status"]')?.textContent?.trim() ?? '';
  const macrotask = async (): Promise<void> => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await flush();
  };
  /** A key press: on the handle to pick up, then on the document, where the keyboard sensor listens. */
  async function key(code: string, target: EventTarget = document): Promise<void> {
    await act(async () => {
      target.dispatchEvent(new KeyboardEvent('keydown', { code, key: code, bubbles: true, cancelable: true }));
    });
    await macrotask();
  }
  async function pickUp(text: string): Promise<void> {
    const button = handle(text);
    await act(async () => button.focus());
    await key('Space', button);
  }
  const pointer = (type: string, target: EventTarget, x: number, y: number): void => {
    target.dispatchEvent(
      new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, isPrimary: true }),
    );
  };
  /** A pointer drag from a line's handle through the given points, released at the last one. */
  async function drag(text: string, ...points: Array<[number, number]>): Promise<void> {
    const button = handle(text);
    const start = button.getBoundingClientRect();
    await act(async () => pointer('pointerdown', button, start.left + 16, start.top + 16));
    for (const [x, y] of points) {
      await act(async () => pointer('pointermove', document, x, y));
      await flush();
    }
    const [x, y] = points.at(-1)!;
    await act(async () => pointer('pointerup', document, x, y));
    await flush();
  }
  const ranks = (): Array<[string, PriorityQuadrant, number]> =>
    store
      .map((p): [string, PriorityQuadrant, number] => [p.text, p.quadrant, p.rank])
      .sort((a, b) => a[1] - b[1] || a[2] - b[2]);
  const otherCalls = (): string[] =>
    Object.entries(api)
      .filter(([name, fn]) => !['listPriorities', 'movePriority'].includes(name) && fn.mock.calls.length > 0)
      .map(([name]) => name);

  it('Rank inside a quadrant', async () => {
    store = [
      make('p1', 1, 0, 'Land the pricing decision'),
      make('p2', 1, 1, 'Protect the launch date'),
      make('p3', 1, 2, 'Be home Saturdays', 5),
    ];
    await mount();
    // Q1's lines are at y 60, 104 and 148. Drag the third line's handle up onto the first line.
    await drag('Be home Saturdays', [30, 160], [30, 120], [30, 70]);

    expect(api.movePriority).toHaveBeenCalledTimes(1);
    expect(api.movePriority).toHaveBeenCalledWith({ id: 'p3', to: { quadrant: 1, index: 0 } });
    expect(liveRegion()).toBe('Dropped Be home Saturdays, position 1 of 3 in Urgent and important');
    expect(lineTexts('Urgent and important')).toEqual([
      'Be home Saturdays',
      'Land the pricing decision',
      'Protect the launch date',
    ]);
    // The text and the Today mark stay.
    expect(store.find((p) => p.id === 'p3')).toMatchObject({ text: 'Be home Saturdays', todayMarkedAt: 5 });
    expect(otherCalls()).toEqual([]);

    // After a restart the page reads the saved order.
    act(() => root.unmount());
    root = createRoot(host);
    await mount();
    expect(lineTexts('Urgent and important')).toEqual([
      'Be home Saturdays',
      'Land the pricing decision',
      'Protect the launch date',
    ]);
  });

  it('Move to another quadrant', async () => {
    store = [
      make('h', 2, 0, 'Hire a platform lead'),
      make('g', 2, 1, 'Decide without me'),
      make('w', 4, 0, 'Rebuild the team wiki'),
      make('s', 4, 1, 'Spring conference talk'),
    ];
    await mount();
    // Neither is bottom right (its second line at y 454); Important and not urgent is top right (its second line at
    // y 104). Drag onto that second line.
    await drag('Spring conference talk', [530, 460], [530, 300], [530, 120]);

    expect(api.movePriority).toHaveBeenCalledTimes(1);
    expect(api.movePriority).toHaveBeenCalledWith({ id: 's', to: { quadrant: 2, index: 1 } });
    expect(lineTexts('Important and not urgent')).toEqual([
      'Hire a platform lead',
      'Spring conference talk',
      'Decide without me',
    ]);
    expect(lineTexts('Neither')).toEqual(['Rebuild the team wiki']);
    expect(ranks()).toEqual([
      ['Hire a platform lead', 2, 0],
      ['Spring conference talk', 2, 1],
      ['Decide without me', 2, 2],
      ['Rebuild the team wiki', 4, 0],
    ]);
    // No request to the model: the page sends the move and reads, nothing else.
    expect(otherCalls()).toEqual([]);
  });

  it('Keyboard', async () => {
    store = [
      make('a', 1, 0, 'Define pricing increments'),
      make('b', 1, 1, 'Protect the launch date'),
      make('h', 2, 0, 'Hire a platform lead'),
      make('w', 4, 0, 'Rebuild the team wiki'),
    ];
    await mount();
    const title = (q: string): string => `Define pricing increments, position ${q}`;

    await pickUp('Define pricing increments');
    expect(liveRegion()).toBe(`Picked up ${title('1 of 2 in Urgent and important')}`);
    // Down: below the next line.
    await key('ArrowDown');
    expect(liveRegion()).toBe(title('2 of 2 in Urgent and important'));
    // Up: back above it.
    await key('ArrowUp');
    expect(liveRegion()).toBe(title('1 of 2 in Urgent and important'));
    // Down twice: past the last line into the empty quadrant below.
    await key('ArrowDown');
    await key('ArrowDown');
    expect(liveRegion()).toBe(title('1 of 1 in Urgent and not important'));
    expect(lineTexts('Urgent and not important')).toEqual(['Define pricing increments']);
    // Right: into Neither.
    await key('ArrowRight');
    expect(liveRegion()).toBe(title('1 of 2 in Neither'));
    // Up: into Important and not urgent.
    await key('ArrowUp');
    expect(liveRegion()).toBe(title('1 of 2 in Important and not urgent'));
    expect(api.movePriority).not.toHaveBeenCalled();

    // Space drops it: one move, and the page reads the saved order.
    await key('Space');
    expect(liveRegion()).toBe(`Dropped ${title('1 of 2 in Important and not urgent')}`);
    expect(api.movePriority).toHaveBeenCalledTimes(1);
    expect(api.movePriority).toHaveBeenCalledWith({ id: 'a', to: { quadrant: 2, index: 0 } });
    expect(lineTexts('Important and not urgent')).toEqual(['Define pricing increments', 'Hire a platform lead']);
    expect(lineTexts('Urgent and important')).toEqual(['Protect the launch date']);

    // Left: from Important and not urgent back to Urgent and important.
    await pickUp('Define pricing increments');
    await key('ArrowLeft');
    expect(liveRegion()).toBe(title('1 of 2 in Urgent and important'));
    await key('Enter');
    expect(api.movePriority).toHaveBeenLastCalledWith({ id: 'a', to: { quadrant: 1, index: 0 } });
    expect(lineTexts('Urgent and important')).toEqual(['Define pricing increments', 'Protect the launch date']);
    expect(otherCalls()).toEqual([]);
  });

  it('Escape cancels a keyboard move: the line goes back and nothing is saved', async () => {
    store = [make('a', 1, 0, 'Define pricing increments'), make('b', 1, 1, 'Protect the launch date')];
    await mount();
    await pickUp('Define pricing increments');
    await key('ArrowDown');
    await key('ArrowDown');
    expect(lineTexts('Urgent and not important')).toEqual(['Define pricing increments']);
    await key('Escape');
    expect(liveRegion()).toBe('Move cancelled. Define pricing increments, position 1 of 2 in Urgent and important');
    expect(lineTexts('Urgent and important')).toEqual(['Define pricing increments', 'Protect the launch date']);
    expect(lineTexts('Urgent and not important')).toEqual([]);
    expect(api.movePriority).not.toHaveBeenCalled();
  });

  it('a drop at the same place calls nothing', async () => {
    store = [make('a', 1, 0, 'Define pricing increments'), make('b', 1, 1, 'Protect the launch date')];
    await mount();
    await pickUp('Define pricing increments');
    await key('Space');
    await drag('Protect the launch date', [30, 120], [30, 125]);
    expect(api.movePriority).not.toHaveBeenCalled();
    expect(lineTexts('Urgent and important')).toEqual(['Define pricing increments', 'Protect the launch date']);
  });

  it('a failed move puts the line back and says so', async () => {
    store = [make('a', 1, 0, 'Define pricing increments'), make('h', 2, 0, 'Hire a platform lead')];
    api.movePriority!.mockRejectedValueOnce(new Error('database-locked'));
    await mount();
    await pickUp('Define pricing increments');
    await key('ArrowRight');
    await key('Space');

    expect(api.movePriority).toHaveBeenCalledTimes(1);
    expect(lineTexts('Urgent and important')).toEqual(['Define pricing increments']);
    expect(lineTexts('Important and not urgent')).toEqual(['Hire a platform lead']);
    expect(alertIn('Urgent and important')).toBe('Could not save. Try again.');

    // A refusal does the same; a later move that saves clears the sentence.
    api.movePriority!.mockResolvedValueOnce({ ok: false, reason: 'not-found' });
    await pickUp('Define pricing increments');
    await key('ArrowRight');
    await key('Space');
    expect(lineTexts('Urgent and important')).toEqual(['Define pricing increments']);
    expect(alertIn('Urgent and important')).toBe('Could not save. Try again.');

    await pickUp('Define pricing increments');
    await key('ArrowRight');
    await key('Space');
    expect(lineTexts('Important and not urgent')).toEqual(['Define pricing increments', 'Hire a platform lead']);
    expect(alertIn('Urgent and important')).toBeUndefined();
  });

  it('a re-read during a drag does not reset the drag', async () => {
    store = [
      make('a', 1, 0, 'Define pricing increments'),
      make('b', 1, 1, 'Protect the launch date'),
      make('w', 4, 0, 'Rebuild the team wiki'),
    ];
    await mount();
    await pickUp('Define pricing increments');
    await key('ArrowDown');
    await key('ArrowDown');
    expect(lineTexts('Urgent and not important')).toEqual(['Define pricing increments']);

    // A matcher run or another window announces a change while the user holds the line.
    store.find((p) => p.id === 'b')!.text = 'Protect the launch date at all costs';
    await act(async () => announce());
    await flush();
    expect(api.listPriorities).toHaveBeenCalledTimes(2);
    expect(lineTexts('Urgent and not important')).toEqual(['Define pricing increments']);
    expect(lineTexts('Urgent and important')).toEqual(['Protect the launch date at all costs']);

    await key('Space');
    expect(api.movePriority).toHaveBeenCalledWith({ id: 'a', to: { quadrant: 3, index: 0 } });
    expect(lineTexts('Urgent and not important')).toEqual(['Define pricing increments']);
  });

  // Value: protects=a move made while the previous move is read back (fix round 1 of task 5.3); fails_when=a second
  // drag can start before the read-back lands, so it is computed against the old saved order and silently lost, or the
  // page shows the old order while it waits
  it('keeps the moved order and allows no new drag until the move is read back', async () => {
    store = [
      make('a', 1, 0, 'Land the pricing decision'),
      make('b', 1, 1, 'Protect the launch date'),
      make('c', 1, 2, 'Be home Saturdays'),
    ];
    await mount();
    const saveMove = api.movePriority!.getMockImplementation()!;
    const readList = api.listPriorities!.getMockImplementation()!;
    let releaseMove!: () => void;
    const moveGate = new Promise<void>((resolve) => (releaseMove = resolve));
    api.movePriority!.mockImplementationOnce(async (request: unknown) => {
      await moveGate;
      return saveMove(request);
    });
    const shown = ['Be home Saturdays', 'Land the pricing decision', 'Protect the launch date'];

    await pickUp('Be home Saturdays');
    await key('ArrowUp');
    await key('ArrowUp');
    await key('Space');
    expect(api.movePriority).toHaveBeenCalledTimes(1);
    // The reply has not come: the new order shows and no drag starts.
    expect(lineTexts('Urgent and important')).toEqual(shown);
    expect(handle('Protect the launch date').getAttribute('aria-disabled')).toBe('true');
    await pickUp('Protect the launch date');
    await key('ArrowUp');
    await key('Space');
    expect(api.movePriority).toHaveBeenCalledTimes(1);
    expect(lineTexts('Urgent and important')).toEqual(shown);

    // The reply comes, the read-back has not landed: still the new order and still no drag.
    let releaseRead!: () => void;
    const readGate = new Promise<void>((resolve) => (releaseRead = resolve));
    api.listPriorities!.mockImplementationOnce(async () => {
      const view = await readList();
      await readGate;
      return view;
    });
    await act(async () => releaseMove());
    await flush();
    expect(api.listPriorities).toHaveBeenCalledTimes(2);
    expect(lineTexts('Urgent and important')).toEqual(shown);
    expect(handle('Protect the launch date').getAttribute('aria-disabled')).toBe('true');
    await pickUp('Protect the launch date');
    await key('ArrowUp');
    await key('Space');
    expect(api.movePriority).toHaveBeenCalledTimes(1);
    expect(lineTexts('Urgent and important')).toEqual(shown);

    // The read-back lands: a second move works and starts from the new order.
    await act(async () => releaseRead());
    await flush();
    expect(lineTexts('Urgent and important')).toEqual(shown);
    expect(handle('Protect the launch date').getAttribute('aria-disabled')).toBe('false');
    await pickUp('Protect the launch date');
    await key('ArrowUp');
    await key('Space');
    expect(api.movePriority).toHaveBeenCalledTimes(2);
    expect(api.movePriority).toHaveBeenLastCalledWith({ id: 'b', to: { quadrant: 1, index: 1 } });
    expect(lineTexts('Urgent and important')).toEqual([
      'Be home Saturdays',
      'Protect the launch date',
      'Land the pricing decision',
    ]);
  });

  // Value: protects=review B-fix 5: a read-back that fails after a saved move unlocks the moves and says the read
  // failed, with Retry; fails_when=the handles stay off with no reason; why_new=final review
  it('unlocks the moves and says so when the read-back after a move fails', async () => {
    store = [
      make('a', 1, 0, 'Land the pricing decision'),
      make('b', 1, 1, 'Protect the launch date'),
      make('c', 1, 2, 'Be home Saturdays'),
    ];
    await mount();
    api.listPriorities!.mockRejectedValueOnce(new Error('reader-offline'));
    await pickUp('Be home Saturdays');
    await key('ArrowUp');
    await key('ArrowUp');
    await key('Space');
    await flush();
    expect(api.movePriority).toHaveBeenCalledTimes(1);
    expect(api.listPriorities).toHaveBeenCalledTimes(2);
    expect(handle('Protect the launch date').getAttribute('aria-disabled')).toBe('false');
    const alert = host.querySelector<HTMLElement>('[data-testid="priorities-read-error"]')!;
    expect(alert.textContent).toBe('Could not read your priorities. Retry');
    await act(async () => alert.querySelector('button')!.click());
    await flush();
    expect(host.querySelector('[data-testid="priorities-read-error"]')).toBeNull();
    expect(lineTexts('Urgent and important')).toEqual([
      'Be home Saturdays',
      'Land the pricing decision',
      'Protect the launch date',
    ]);
  });

  // Value: protects=the guard for a read-back that lands before the move's reply (fix round 1 of task 5.3);
  // fails_when=the page waits for another read-back that never comes, so moves stay off
  it('allows the next drag at once when the read-back landed before the reply', async () => {
    store = [make('a', 1, 0, 'Land the pricing decision'), make('b', 1, 1, 'Protect the launch date')];
    await mount();
    const saveMove = api.movePriority!.getMockImplementation()!;
    api.movePriority!.mockImplementationOnce(async (request: unknown) => {
      const result = await saveMove(request);
      // The change announcement and the re-read finish before the reply arrives.
      await new Promise((resolve) => setTimeout(resolve, 0));
      return result;
    });
    await pickUp('Protect the launch date');
    await key('ArrowUp');
    await key('Space');
    await macrotask();
    expect(api.listPriorities).toHaveBeenCalledTimes(2);
    expect(lineTexts('Urgent and important')).toEqual(['Protect the launch date', 'Land the pricing decision']);
    expect(handle('Land the pricing decision').getAttribute('aria-disabled')).toBe('false');
    await pickUp('Land the pricing decision');
    await key('ArrowUp');
    await key('Space');
    expect(api.movePriority).toHaveBeenCalledTimes(2);
    expect(api.movePriority).toHaveBeenLastCalledWith({ id: 'a', to: { quadrant: 1, index: 0 } });
  });

  // Value: protects=a pointer drop downward inside one quadrant sends main the final index; fails_when=the page sends
  // the index of the line it was dropped on before the line left its place, or an off-by-one index
  it('sends the final index for a drop downward inside a quadrant', async () => {
    store = [
      make('a', 1, 0, 'Land the pricing decision'),
      make('b', 1, 1, 'Protect the launch date'),
      make('c', 1, 2, 'Be home Saturdays'),
    ];
    await mount();
    // Q1's lines are at y 60, 104 and 148. Drag the first line's handle down onto the third.
    await drag('Land the pricing decision', [30, 90], [30, 120], [30, 170]);
    expect(api.movePriority).toHaveBeenCalledTimes(1);
    expect(api.movePriority).toHaveBeenCalledWith({ id: 'a', to: { quadrant: 1, index: 2 } });
    expect(lineTexts('Urgent and important')).toEqual([
      'Protect the launch date',
      'Be home Saturdays',
      'Land the pricing decision',
    ]);
  });

  // Value: protects=keyboard focus after a failed move across quadrants (fix round 1 of task 5.3); fails_when=the line
  // goes back to its first quadrant and the focus falls to the page body
  it('gives the focus back to the handle of the line when a keyboard move across quadrants fails', async () => {
    store = [make('a', 1, 0, 'Define pricing increments'), make('h', 2, 0, 'Hire a platform lead')];
    api.movePriority!.mockRejectedValueOnce(new Error('database-locked'));
    await mount();
    await pickUp('Define pricing increments');
    await key('ArrowRight');
    await key('Space');
    await macrotask();
    expect(lineTexts('Urgent and important')).toEqual(['Define pricing increments']);
    expect(document.activeElement).toBe(handle('Define pricing increments'));
    expect(quadrant('Urgent and important').contains(document.activeElement)).toBe(true);
  });

  // Value: protects=the focus the user moved elsewhere while a move was pending (fix round 2 of task 5.3);
  // fails_when=a failed move takes the focus from the field the user is in, so the next Space or Enter picks a line up
  it('leaves the focus where the user put it when a pending move fails', async () => {
    store = [make('a', 1, 0, 'Define pricing increments'), make('h', 2, 0, 'Hire a platform lead')];
    let reject!: (failure: Error) => void;
    api.movePriority!.mockImplementationOnce(
      () => new Promise((_resolve, fail: (failure: Error) => void) => (reject = fail)),
    );
    await mount();
    await pickUp('Define pricing increments');
    await key('ArrowRight');
    await key('Space');
    await macrotask();
    expect(api.movePriority).toHaveBeenCalledTimes(1);

    const field = newLine('Neither');
    await act(async () => field.focus());
    await act(async () => reject(new Error('database-locked')));
    await macrotask();
    expect(lineTexts('Urgent and important')).toEqual(['Define pricing increments']);
    expect(alertIn('Urgent and important')).toBe('Could not save. Try again.');
    expect(document.activeElement).toBe(field);
  });

  /** Holds the page's animation frames until the test runs them, as a busy machine delays them. */
  function holdFrames(): () => Promise<void> {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => frames.push(callback));
    return async () => {
      await act(async () => {
        for (const callback of frames.splice(0)) callback(performance.now());
      });
    };
  }

  // Value: protects=the focus the user moves right after a keyboard drop (follow-up 3 of task 5.3: dnd-kit's own focus
  // restore focused the handle in the next animation frame, without a check, so a late frame took the focus from the
  // field the user had moved to); fails_when=a frame that runs after the user's focus move puts the focus on the handle
  it('a late animation frame after a keyboard drop does not take the focus the user moved', async () => {
    store = [make('a', 1, 0, 'Define pricing increments'), make('h', 2, 0, 'Hire a platform lead')];
    let reject!: (failure: Error) => void;
    api.movePriority!.mockImplementationOnce(
      () => new Promise((_resolve, fail: (failure: Error) => void) => (reject = fail)),
    );
    await mount();
    const runFrames = holdFrames();
    await pickUp('Define pricing increments');
    await key('ArrowRight');
    await key('Space');
    expect(api.movePriority).toHaveBeenCalledTimes(1);

    // The user moves the focus before the frame that follows the drop has run.
    const field = newLine('Neither');
    await act(async () => field.focus());
    await runFrames();
    expect(document.activeElement).toBe(field);

    await act(async () => reject(new Error('database-locked')));
    await flush();
    await runFrames();
    expect(lineTexts('Urgent and important')).toEqual(['Define pricing increments']);
    expect(document.activeElement).toBe(field);
  });

  // Value: protects=the handle keeps or gets the focus after a keyboard drop that remounts the line in another
  // quadrant, without waiting for an animation frame (follow-up 3 of task 5.3); fails_when=the focus stays on the page
  // body after the drop
  it('gives the handle the focus right after a keyboard drop into another quadrant', async () => {
    store = [make('a', 1, 0, 'Define pricing increments'), make('h', 2, 0, 'Hire a platform lead')];
    await mount();
    holdFrames();
    await pickUp('Define pricing increments');
    await key('ArrowRight');
    await key('Space');
    expect(api.movePriority).toHaveBeenCalledWith({ id: 'a', to: { quadrant: 2, index: 0 } });
    expect(document.activeElement).toBe(handle('Define pricing increments'));
    expect(quadrant('Important and not urgent').contains(document.activeElement)).toBe(true);
  });

  // Value: protects=the Today mark is not a drag handle (task 5.4); fails_when=a press on the mark and a pointer move
  // away from it starts a drag or sends a move, or the mark carries the sortable attributes
  it('starts no drag from the Today mark', async () => {
    store = [make('a', 1, 0, 'Define pricing increments'), make('b', 1, 1, 'Hire a platform lead')];
    await mount();
    const mark = host.querySelector<HTMLInputElement>('input[aria-label="Today: Define pricing increments"]')!;
    expect(mark.hasAttribute('aria-roledescription')).toBe(false);
    await act(async () => pointer('pointerdown', mark, 30, 70));
    for (const [x, y] of [
      [30, 90],
      [30, 120],
      [530, 120],
    ] as const) {
      await act(async () => pointer('pointermove', document, x, y));
      await flush();
    }
    await act(async () => pointer('pointerup', document, 530, 120));
    await flush();
    expect(api.movePriority).not.toHaveBeenCalled();
    expect(liveRegion()).toBe('');
    expect(lineTexts('Urgent and important')).toEqual(['Define pricing increments', 'Hire a platform lead']);
  });

  // Value: protects=one arrow key press makes one move from the first line, the last line and a single line, into a
  // quadrant with lines and into an empty one (follow-up 1 of task 5.3, found by the Electron spec of task 5.7);
  // fails_when=the keyboard coordinates pick the line's own open part, which starts above its first line, so Up from
  // the first line of a lower quadrant stays put
  it('one ArrowUp from the first line of a lower quadrant lands in the quadrant above', async () => {
    store = [make('a', 1, 0, 'Alpha'), make('b', 3, 0, 'Bravo'), make('c', 4, 0, 'Charlie')];
    await mount();
    await pickUp('Bravo');
    expect(liveRegion()).toBe('Picked up Bravo, position 1 of 1 in Urgent and not important');
    await key('ArrowUp');
    expect(liveRegion()).toBe('Bravo, position 1 of 2 in Urgent and important');
    await key('Space');
    expect(api.movePriority).toHaveBeenCalledWith({ id: 'b', to: { quadrant: 1, index: 0 } });
    expect(lineTexts('Urgent and important')).toEqual(['Bravo', 'Alpha']);
  });

  type Press = { name: string; store: Priority[]; text: string; code: string; heard: string; to: unknown };
  const id = (store: Priority[], text: string): string => store.find((p) => p.text === text)!.id;
  /** One press, then Space: the announcement, the shown line and the one `move` it sends. */
  async function pressAndDrop(press: Press): Promise<void> {
    store = press.store;
    await mount();
    await pickUp(press.text);
    await key(press.code);
    expect(liveRegion()).toBe(press.heard);
    await key('Space');
    expect(api.movePriority).toHaveBeenCalledTimes(1);
    expect(api.movePriority).toHaveBeenCalledWith({ id: id(press.store, press.text), to: press.to });
  }
  /** One press that has no place to go: the line stays, the page still says the pick-up, the drop sends nothing. */
  async function pressAndStay(press: Omit<Press, 'heard' | 'to'>): Promise<void> {
    store = press.store;
    await mount();
    const before = QUADRANT_TITLES.map((title) => lineTexts(title));
    await pickUp(press.text);
    const pickedUp = liveRegion();
    expect(pickedUp).toMatch(/^Picked up /);
    await key(press.code);
    expect(liveRegion()).toBe(pickedUp);
    expect(QUADRANT_TITLES.map((title) => lineTexts(title))).toEqual(before);
    await key('Space');
    expect(api.movePriority).not.toHaveBeenCalled();
    expect(QUADRANT_TITLES.map((title) => lineTexts(title))).toEqual(before);
  }
  const QUADRANT_TITLES = [
    'Urgent and important',
    'Important and not urgent',
    'Urgent and not important',
    'Neither',
  ] as const;

  const ONE_PRESS: Press[] = [
    {
      name: 'Up from the first of two lines into a quadrant with lines',
      store: [make('a', 1, 0, 'Alpha'), make('b', 3, 0, 'Bravo'), make('d', 3, 1, 'Delta')],
      text: 'Bravo',
      code: 'ArrowUp',
      heard: 'Bravo, position 1 of 2 in Urgent and important',
      to: { quadrant: 1, index: 0 },
    },
    {
      name: 'Up from a single line into an empty quadrant',
      store: [make('b', 3, 0, 'Bravo')],
      text: 'Bravo',
      code: 'ArrowUp',
      heard: 'Bravo, position 1 of 1 in Urgent and important',
      to: { quadrant: 1, index: 0 },
    },
    {
      name: 'Up from the first line of Neither into Important and not urgent',
      store: [make('h', 2, 0, 'Hotel'), make('c', 4, 0, 'Charlie')],
      text: 'Charlie',
      code: 'ArrowUp',
      heard: 'Charlie, position 1 of 2 in Important and not urgent',
      to: { quadrant: 2, index: 0 },
    },
    {
      name: 'Up from the last line inside its quadrant',
      store: [make('b', 3, 0, 'Bravo'), make('d', 3, 1, 'Delta')],
      text: 'Delta',
      code: 'ArrowUp',
      heard: 'Delta, position 1 of 2 in Urgent and not important',
      to: { quadrant: 3, index: 0 },
    },
    {
      name: 'Down from the first line inside its quadrant',
      store: [make('a', 1, 0, 'Alpha'), make('e', 1, 1, 'Echo')],
      text: 'Alpha',
      code: 'ArrowDown',
      heard: 'Alpha, position 2 of 2 in Urgent and important',
      to: { quadrant: 1, index: 1 },
    },
    {
      name: 'Down from the last line into a quadrant with lines',
      store: [make('a', 1, 0, 'Alpha'), make('e', 1, 1, 'Echo'), make('b', 3, 0, 'Bravo')],
      text: 'Echo',
      code: 'ArrowDown',
      heard: 'Echo, position 1 of 2 in Urgent and not important',
      to: { quadrant: 3, index: 0 },
    },
    {
      name: 'Down from a single line into an empty quadrant',
      store: [make('a', 1, 0, 'Alpha')],
      text: 'Alpha',
      code: 'ArrowDown',
      heard: 'Alpha, position 1 of 1 in Urgent and not important',
      to: { quadrant: 3, index: 0 },
    },
    {
      name: 'Down from the last line of Urgent and important into the empty quadrant below, when the next quadrant has more lines',
      store: [make('a', 1, 0, 'Alpha'), make('h', 2, 0, 'Hotel'), make('i', 2, 1, 'India'), make('j', 2, 2, 'Juliett')],
      text: 'Alpha',
      code: 'ArrowDown',
      heard: 'Alpha, position 1 of 1 in Urgent and not important',
      to: { quadrant: 3, index: 0 },
    },
    {
      name: 'Right from a single line into a quadrant with lines',
      store: [make('a', 1, 0, 'Alpha'), make('h', 2, 0, 'Hotel')],
      text: 'Alpha',
      code: 'ArrowRight',
      heard: 'Alpha, position 1 of 2 in Important and not urgent',
      to: { quadrant: 2, index: 0 },
    },
    {
      name: 'Right from the last line into an empty quadrant',
      store: [make('b', 3, 0, 'Bravo'), make('d', 3, 1, 'Delta')],
      text: 'Delta',
      code: 'ArrowRight',
      heard: 'Delta, position 1 of 1 in Neither',
      to: { quadrant: 4, index: 0 },
    },
    {
      name: 'Right from the third line into an empty quadrant whose open part ends above it',
      store: [make('a', 1, 0, 'Alpha'), make('e', 1, 1, 'Echo'), make('f', 1, 2, 'Foxtrot')],
      text: 'Foxtrot',
      code: 'ArrowRight',
      heard: 'Foxtrot, position 1 of 1 in Important and not urgent',
      to: { quadrant: 2, index: 0 },
    },
    {
      name: 'Left from the first line into an empty quadrant',
      store: [make('h', 2, 0, 'Hotel'), make('i', 2, 1, 'India')],
      text: 'Hotel',
      code: 'ArrowLeft',
      heard: 'Hotel, position 1 of 1 in Urgent and important',
      to: { quadrant: 1, index: 0 },
    },
    {
      name: 'Left from a single line into a quadrant with lines',
      store: [make('b', 3, 0, 'Bravo'), make('c', 4, 0, 'Charlie')],
      text: 'Charlie',
      code: 'ArrowLeft',
      heard: 'Charlie, position 1 of 2 in Urgent and not important',
      to: { quadrant: 3, index: 0 },
    },
  ];
  for (const press of ONE_PRESS) {
    it(`one key press makes one move: ${press.name}`, async () => {
      await pressAndDrop(press);
    });
  }

  // Value: protects=an arrow key with no quadrant in its direction moves nothing (follow-up 2 of task 5.3);
  // fails_when=Up or Down goes sideways into the other quadrant of the same row, or Left or Right goes to another row
  const NO_MOVE: Array<Omit<Press, 'heard' | 'to'>> = [
    {
      name: 'Up from the first line of Urgent and important',
      store: [make('a', 1, 0, 'Alpha'), make('e', 1, 1, 'Echo'), make('h', 2, 0, 'Hotel')],
      text: 'Alpha',
      code: 'ArrowUp',
    },
    {
      name: 'Up from the first line of Important and not urgent',
      store: [make('a', 1, 0, 'Alpha'), make('h', 2, 0, 'Hotel'), make('i', 2, 1, 'India')],
      text: 'Hotel',
      code: 'ArrowUp',
    },
    {
      name: 'Down from the last line of Urgent and not important, beside a longer Neither',
      store: [make('b', 3, 0, 'Bravo'), make('c', 4, 0, 'Charlie'), make('k', 4, 1, 'Kilo'), make('l', 4, 2, 'Lima')],
      text: 'Bravo',
      code: 'ArrowDown',
    },
    {
      name: 'Down from the last line of Neither, beside a longer Urgent and not important',
      store: [make('b', 3, 0, 'Bravo'), make('d', 3, 1, 'Delta'), make('m', 3, 2, 'Mike'), make('c', 4, 0, 'Charlie')],
      text: 'Charlie',
      code: 'ArrowDown',
    },
    {
      name: 'Left from Urgent and important',
      store: [make('a', 1, 0, 'Alpha'), make('b', 3, 0, 'Bravo')],
      text: 'Alpha',
      code: 'ArrowLeft',
    },
    {
      name: 'Left from Urgent and not important',
      store: [make('a', 1, 0, 'Alpha'), make('b', 3, 0, 'Bravo')],
      text: 'Bravo',
      code: 'ArrowLeft',
    },
    {
      name: 'Right from Important and not urgent',
      store: [make('h', 2, 0, 'Hotel'), make('c', 4, 0, 'Charlie')],
      text: 'Hotel',
      code: 'ArrowRight',
    },
    {
      name: 'Right from Neither',
      store: [make('h', 2, 0, 'Hotel'), make('c', 4, 0, 'Charlie')],
      text: 'Charlie',
      code: 'ArrowRight',
    },
  ];
  for (const press of NO_MOVE) {
    it(`one key press with no place in its direction moves nothing: ${press.name}`, async () => {
      await pressAndStay(press);
    });
  }

  // Value: protects=the one-column layout under 900px, where every quadrant is in the same column (follow-up 2 of
  // task 5.3); fails_when=Up or Down cannot reach the quadrant above or below, or Left or Right moves a line
  describe('in the one-column layout', () => {
    beforeEach(() => {
      stacked = true;
    });

    it('Up goes into the quadrant above', async () => {
      await pressAndDrop({
        name: 'stacked Up',
        store: [make('a', 1, 0, 'Alpha'), make('h', 2, 0, 'Hotel')],
        text: 'Hotel',
        code: 'ArrowUp',
        heard: 'Hotel, position 1 of 2 in Urgent and important',
        to: { quadrant: 1, index: 0 },
      });
    });

    it('Down goes into the empty quadrant below', async () => {
      await pressAndDrop({
        name: 'stacked Down',
        store: [make('a', 1, 0, 'Alpha'), make('h', 2, 0, 'Hotel')],
        text: 'Hotel',
        code: 'ArrowDown',
        heard: 'Hotel, position 1 of 1 in Urgent and not important',
        to: { quadrant: 3, index: 0 },
      });
    });

    it('Left and Right move nothing', async () => {
      const lines = [make('a', 1, 0, 'Alpha'), make('h', 2, 0, 'Hotel')];
      await pressAndStay({ name: 'stacked Left', store: lines, text: 'Hotel', code: 'ArrowLeft' });
      act(() => root.unmount());
      root = createRoot(host);
      await pressAndStay({ name: 'stacked Right', store: lines, text: 'Alpha', code: 'ArrowRight' });
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Today marks and the new-day band (task 5.4, specs "The user marks priorities for today" and "A new day asks to keep
// or reset"), through the real hook against the fake bridge.

describe('today', () => {
  const mark = (text: string): HTMLInputElement => {
    const found = host.querySelector<HTMLInputElement>(`input[type="checkbox"][aria-label="Today: ${text}"]`);
    if (!found) throw new Error(`no Today mark for ${text}`);
    return found;
  };
  const marks = (): Array<[string, boolean]> =>
    [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].map((box) => [
      box.getAttribute('aria-label')!,
      box.checked,
    ]);
  const pageButton = (name: string): HTMLButtonElement | undefined =>
    [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === name);
  const band = (): HTMLElement | null => host.querySelector('.brief-priorities__day-prompt');
  const calls = (): string[] =>
    Object.entries(api)
      .filter(([, fn]) => fn.mock.calls.length > 0)
      .map(([name]) => name);
  const shape = (): Array<[string, string, PriorityQuadrant, number]> =>
    store.map((p) => [p.id, p.text, p.quadrant, p.rank]);

  it('offers a Today mark on every line of every quadrant, under a Today column head', async () => {
    store = [
      make('a', 1, 0, 'Ship it'),
      make('b', 2, 0, 'Hire'),
      make('c', 3, 0, 'Exec update'),
      make('d', 4, 0, 'Wiki'),
    ];
    await mount();
    for (const section of host.querySelectorAll('section')) {
      expect(section.querySelector('.brief-priorities__today-head')?.textContent).toBe('Today');
      expect(section.querySelectorAll('li input[type="checkbox"]')).toHaveLength(1);
    }
  });

  it('Mark', async () => {
    store = [make('x', 3, 0, 'Exec update goes out every Friday'), make('y', 3, 1, 'Procurement under a week')];
    await mount();
    expect(mark('Exec update goes out every Friday').checked).toBe(false);
    await act(async () => mark('Exec update goes out every Friday').click());
    await flush();

    expect(api.setPriorityToday).toHaveBeenCalledTimes(1);
    expect(api.setPriorityToday).toHaveBeenCalledWith({ id: 'x', marked: true });
    expect(store.find((p) => p.id === 'x')!.todayMarkedAt).not.toBeNull();
    expect(mark('Exec update goes out every Friday').checked).toBe(true);
    expect(mark('Procurement under a week').checked).toBe(false);
    // The page saves the mark and reads it back; nothing else goes out.
    expect(calls()).toEqual(['listPriorities', 'setPriorityToday']);

    await act(async () => mark('Exec update goes out every Friday').click());
    await flush();
    expect(api.setPriorityToday).toHaveBeenLastCalledWith({ id: 'x', marked: false });
    expect(mark('Exec update goes out every Friday').checked).toBe(false);
  });

  it.each([
    ['fails', () => api.setPriorityToday!.mockRejectedValueOnce(new Error('database-locked'))],
    ['is refused', () => api.setPriorityToday!.mockResolvedValueOnce({ ok: false, reason: 'not-found' })],
  ])('keeps the mark as saved and says so when the write %s', async (_name, arrange) => {
    store = [make('x', 2, 0, 'Hire a platform lead')];
    arrange();
    await mount();
    await act(async () => mark('Hire a platform lead').click());
    await flush();
    expect(mark('Hire a platform lead').checked).toBe(false);
    expect(alertIn('Important and not urgent')).toBe('Could not save. Try again.');
    expect(store[0]!.todayMarkedAt).toBeNull();
  });

  it("Clear today's focus", async () => {
    store = [
      make('a', 1, 0, 'Ship the release', 1),
      make('b', 1, 1, 'Hire a designer', 2),
      make('c', 2, 0, 'Two deep-work blocks', 3),
      make('d', 4, 0, 'Rebuild the team wiki', 4),
      make('e', 4, 1, 'Spring conference talk'),
    ];
    const before = shape();
    await mount();
    const clear = pageButton("Clear today's focus")!;
    expect(host.querySelector('.page__header')!.contains(clear)).toBe(true);
    await act(async () => clear.click());
    await flush();

    expect(api.clearPriorityTodayMarks).toHaveBeenCalledTimes(1);
    expect(marks().every(([, checked]) => !checked)).toBe(true);
    expect(store.every((p) => p.todayMarkedAt === null)).toBe(true);
    expect(shape()).toEqual(before);
    expect(lineTexts('Urgent and important')).toEqual(['Ship the release', 'Hire a designer']);
    expect(lineTexts('Neither')).toEqual(['Rebuild the team wiki', 'Spring conference talk']);
    // With no mark left, the button is gone, not disabled.
    expect(pageButton("Clear today's focus")).toBeUndefined();
    expect(calls()).toEqual(['listPriorities', 'clearPriorityTodayMarks']);
  });

  // Value: protects=the keyboard focus when a control leaves the page (correction 1 of task 5.4); fails_when=the focus
  // falls to the page body after a saved Clear today's focus or after the band leaves, or the page takes the focus
  // from a field the user moved to
  it("gives the focus to the page heading when Clear today's focus leaves after a saved clear", async () => {
    store = [make('a', 1, 0, 'Ship the release', 1)];
    await mount();
    const clear = pageButton("Clear today's focus")!;
    await act(async () => clear.focus());
    await act(async () => clear.click());
    await flush();
    expect(pageButton("Clear today's focus")).toBeUndefined();
    const heading = host.querySelector('h1')!;
    expect(heading.textContent).toBe('Priorities');
    expect(heading.getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(heading);
  });

  it("leaves the focus where the user put it when Clear today's focus leaves", async () => {
    store = [make('a', 1, 0, 'Ship the release', 1)];
    let reply!: () => void;
    api.clearPriorityTodayMarks!.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          reply = () => {
            for (const p of store) p.todayMarkedAt = null;
            queueMicrotask(announce);
            resolve({ ok: true });
          };
        }),
    );
    await mount();
    const clear = pageButton("Clear today's focus")!;
    await act(async () => clear.focus());
    await act(async () => clear.click());
    const field = newLine('Neither');
    await act(async () => field.focus());
    await act(async () => reply());
    await flush();
    expect(pageButton("Clear today's focus")).toBeUndefined();
    expect(document.activeElement).toBe(field);
  });

  it('gives the focus to the page heading when the band leaves after an answer', async () => {
    store = [make('a', 1, 0, 'Ship the release', 1)];
    dayPrompt = true;
    await mount();
    const keep = pageButton('Keep')!;
    await act(async () => keep.focus());
    await act(async () => keep.click());
    await flush();
    expect(band()).toBeNull();
    expect(document.activeElement).toBe(host.querySelector('h1'));
  });

  // Value: protects=one clear per intent (fix round 1 of task 5.4); fails_when=a double click sends two clears
  it("sends one clear for a double click on Clear today's focus", async () => {
    store = [make('a', 1, 0, 'Ship the release', 1)];
    let reply!: () => void;
    api.clearPriorityTodayMarks!.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          reply = () => {
            for (const p of store) p.todayMarkedAt = null;
            queueMicrotask(announce);
            resolve({ ok: true });
          };
        }),
    );
    await mount();
    const clear = pageButton("Clear today's focus")!;
    await act(async () => clear.click());
    await act(async () => clear.click());
    expect(api.clearPriorityTodayMarks).toHaveBeenCalledTimes(1);
    await act(async () => reply());
    await flush();
    expect(pageButton("Clear today's focus")).toBeUndefined();
    expect(api.clearPriorityTodayMarks).toHaveBeenCalledTimes(1);
  });

  // Value: protects=the band after a saved answer when the re-read still asks (fix round 1 of task 5.4);
  // fails_when=the band stays with both buttons off until the user opens the page again
  it('offers Keep and Reset again when the read after a saved answer still asks', async () => {
    store = [make('a', 1, 0, 'Ship the release', 1)];
    dayPrompt = true;
    // Main saves the answer, and the next read still asks (for example a counted Done from before today).
    api.answerPriorityDayPrompt!.mockImplementationOnce(async () => {
      queueMicrotask(announce);
      return { ok: true };
    });
    await mount();
    await act(async () => pageButton('Keep')!.click());
    await flush();
    expect(api.listPriorities).toHaveBeenCalledTimes(2);
    expect(band()).not.toBeNull();
    expect(pageButton('Keep')!.disabled).toBe(false);
    expect(pageButton('Reset')!.disabled).toBe(false);
    expect(band()!.querySelector('[role="alert"]')).toBeNull();
    await act(async () => pageButton('Reset')!.click());
    await flush();
    expect(api.answerPriorityDayPrompt).toHaveBeenCalledTimes(2);
    expect(api.answerPriorityDayPrompt).toHaveBeenLastCalledWith({ choice: 'reset' });
    expect(band()).toBeNull();
  });

  it("shows no Clear today's focus when no line has a mark", async () => {
    store = [make('a', 1, 0, 'Ship the release')];
    await mount();
    expect(pageButton("Clear today's focus")).toBeUndefined();
    await act(async () => mark('Ship the release').click());
    await flush();
    expect(pageButton("Clear today's focus")).toBeDefined();
  });

  it("keeps the marks and says so when Clear today's focus does not save", async () => {
    store = [make('a', 1, 0, 'Ship the release', 1)];
    api.clearPriorityTodayMarks!.mockRejectedValueOnce(new Error('database-locked'));
    await mount();
    await act(async () => pageButton("Clear today's focus")!.click());
    await flush();
    expect(mark('Ship the release').checked).toBe(true);
    expect(host.querySelector('.page__header [role="alert"]')?.textContent).toBe('Could not save. Try again.');
    expect(pageButton("Clear today's focus")).toBeDefined();
  });

  it('Keep', async () => {
    store = [
      make('a', 1, 0, 'Ship the release', 1),
      make('b', 2, 0, 'Hire a platform lead', 2),
      make('c', 3, 0, 'Exec update'),
    ];
    dayPrompt = true;
    const before = shape();
    await mount();
    // The band sits above the quadrants.
    const grid = host.querySelector('.brief-priorities__grid')!;
    expect(band()!.compareDocumentPosition(grid) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await act(async () => pageButton('Keep')!.click());
    await flush();

    expect(api.answerPriorityDayPrompt).toHaveBeenCalledTimes(1);
    expect(api.answerPriorityDayPrompt).toHaveBeenCalledWith({ choice: 'keep' });
    expect(marks()).toEqual([
      ['Today: Ship the release', true],
      ['Today: Hire a platform lead', true],
      ['Today: Exec update', false],
      // Neither is empty, so its ready line has a Today mark of its own.
      ['Today: new priority in Neither', false],
    ]);
    expect(shape()).toEqual(before);
    expect(band()).toBeNull();
    // The prompt does not show again today: a later visit reads no prompt.
    act(() => root.unmount());
    root = createRoot(host);
    await mount();
    expect(band()).toBeNull();
  });

  it('Reset', async () => {
    store = [make('a', 1, 0, 'Ship the release', 1), make('b', 4, 0, 'Rebuild the team wiki', 2)];
    dayPrompt = true;
    const before = shape();
    await mount();
    await act(async () => pageButton('Reset')!.click());
    await flush();

    expect(api.answerPriorityDayPrompt).toHaveBeenCalledTimes(1);
    expect(api.answerPriorityDayPrompt).toHaveBeenCalledWith({ choice: 'reset' });
    // Main clears the marks and the done counts; the page shows the read-back and sends nothing else.
    expect(marks().every(([, checked]) => !checked)).toBe(true);
    expect(shape()).toEqual(before);
    expect(band()).toBeNull();
    expect(calls()).toEqual(['listPriorities', 'answerPriorityDayPrompt']);
  });

  it('Nothing to ask', async () => {
    store = [make('a', 1, 0, 'Ship the release')];
    dayPrompt = false;
    await mount();
    expect(band()).toBeNull();
    expect(pageButton('Keep')).toBeUndefined();
    expect(pageButton('Reset')).toBeUndefined();
  });

  it('sends one answer and keeps both buttons off while it is in flight', async () => {
    store = [make('a', 1, 0, 'Ship the release', 1)];
    dayPrompt = true;
    let reply!: (value: unknown) => void;
    api.answerPriorityDayPrompt!.mockImplementationOnce(
      ({ choice }: { choice: 'keep' | 'reset' }) =>
        new Promise((resolve) => {
          reply = (value) => {
            if (choice === 'keep') dayPrompt = false;
            queueMicrotask(announce);
            resolve(value);
          };
        }),
    );
    await mount();
    await act(async () => pageButton('Keep')!.click());
    expect(pageButton('Keep')!.getAttribute('aria-disabled')).toBe('true');
    expect(pageButton('Reset')!.getAttribute('aria-disabled')).toBe('true');
    await act(async () => pageButton('Reset')!.click());
    expect(api.answerPriorityDayPrompt).toHaveBeenCalledTimes(1);
    await act(async () => reply({ ok: true }));
    await flush();
    expect(band()).toBeNull();
  });

  it('calls nothing when the user leaves the page with no choice, and asks again on the next visit', async () => {
    store = [make('a', 1, 0, 'Ship the release', 1)];
    dayPrompt = true;
    await mount();
    expect(band()).not.toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    expect(calls()).toEqual(['listPriorities']);
    expect(store[0]!.todayMarkedAt).toBe(1);

    await mount();
    expect(band()).not.toBeNull();
    expect(calls()).toEqual(['listPriorities']);
  });
});

// Value: protects=the page shows the matcher status line in its header, under the title (task 5.5, spec "Matching
// stays inside the provider's limits and reports its state"), and follows the status event; fails_when=the page does
// not read the status, draws it outside the header, or ignores a newer event
describe('matcher status', () => {
  const mountInRouter = async (): Promise<void> => {
    await act(async () =>
      root.render(
        React.createElement(
          MemoryRouter,
          { future: { v7_startTransition: true, v7_relativeSplatPath: true } },
          React.createElement(PrioritiesPage),
        ),
      ),
    );
    await flush();
  };
  const statusLine = (): HTMLElement | null => host.querySelector('.brief-priorities__status');

  it('shows the status under the title in the header, and follows the event', async () => {
    matchingStatus = { state: 'off' };
    await mountInRouter();
    const line = statusLine()!;
    const title = host.querySelector('h1.page__title')!;
    expect(host.querySelector('.page__header')!.contains(line)).toBe(true);
    expect(title.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line.querySelector('a')!.getAttribute('href')).toBe(
      '/settings/search-and-assistant?tab=ai-provider&section=matching',
    );
    expect(host.querySelector('[data-testid="priorities-dek"]')).toBeNull();

    await act(async () => matchingReport!({ state: 'matching', done: 120, total: 1166 }));
    expect(statusLine()!.querySelector('.brief-priorities__status-text')!.textContent).toBe(
      'Matching 120 of 1,166 messages',
    );

    await act(async () => matchingReport!({ state: 'idle' }));
    expect(statusLine()!.textContent).toBe(
      'Your priorities decide which messages Inbox shows under Needs your attention.',
    );
    expect(host.querySelector('h1.page__title')!.textContent).toBe('Priorities');
  });

  it('with no saved key, shows what priorities do and asks for no key', async () => {
    matchingStatus = { state: 'no-key' };
    await mountInRouter();
    const dek = host.querySelector('[data-testid="priorities-dek"]')!;
    expect(dek.textContent).toBe('Your priorities decide which messages Inbox shows under Needs your attention.');
    expect(host.querySelector('.page__header')!.textContent).not.toContain('API key');
    expect(dek.querySelector('a')).toBeNull();
  });
});
