// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SlackEmojiListItem } from '../../../../shared/web/sourceEmoji.js';
import type { RecentEmoji } from '../../../../shared/web/types.js';
import { EmojiPicker, type PickedEmoji } from './EmojiPicker.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;
const ACCOUNT_A = '00000000-0000-4000-8000-00000000000a';
const ACCOUNT_B = '00000000-0000-4000-8000-00000000000b';
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  // jsdom has no layout observer; Electron placement is covered by e2e.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.reject(new Error('no network'))),
  );
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const custom = (name: string, extra: Partial<SlackEmojiListItem> = {}): SlackEmojiListItem => ({
  name,
  image: null,
  animated: false,
  aliasChar: null,
  ...extra,
});

function render(props: {
  onPick?: (emoji: PickedEmoji) => void;
  custom?: readonly SlackEmojiListItem[];
  accountId?: string;
  recent?: readonly RecentEmoji[];
}): { onPick: ReturnType<typeof vi.fn>; trigger: () => HTMLButtonElement } {
  const onPick = vi.fn(props.onPick ?? (() => {}));
  act(() =>
    root.render(
      h(EmojiPicker, {
        trigger: h('button', { type: 'button', 'data-testid': 'trigger' }, 'Emoji'),
        onPick,
        ...(props.custom ? { custom: props.custom } : {}),
        ...(props.accountId ? { accountId: props.accountId } : {}),
        ...(props.recent ? { recent: props.recent } : {}),
      }),
    ),
  );
  return { onPick, trigger: () => host.querySelector<HTMLButtonElement>('[data-testid="trigger"]')! };
}

const picker = (): HTMLElement | null => document.querySelector('.emoji-picker');
const search = (): HTMLInputElement => document.querySelector<HTMLInputElement>('input[aria-label="Search emoji"]')!;
const cells = (scope: ParentNode = document): HTMLButtonElement[] => [
  ...scope.querySelectorAll<HTMLButtonElement>('[data-emoji-cell]'),
];
const cell = (name: string): HTMLButtonElement | undefined =>
  cells().find((b) => b.getAttribute('aria-label') === name);

async function open(trigger: HTMLButtonElement): Promise<void> {
  await act(async () => {
    trigger.click();
  });
  await vi.waitFor(() => expect(cells().length).toBeGreaterThan(0));
}

async function type(text: string): Promise<void> {
  const input = search();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function key(target: Element, name: string): Promise<void> {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
  });
}

async function chooseTab(label: string): Promise<void> {
  const tab = document.querySelector<HTMLElement>(`[role="tab"][aria-label="${label}"]`)!;
  await act(async () => {
    tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
  });
}

describe('EmojiPicker', () => {
  it('opens with the search field focused and makes no network request', async () => {
    const { trigger } = render({});
    await open(trigger());
    expect(document.activeElement).toBe(search());
    expect(cell('grinning face')?.textContent).toBe('😀');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('finds 🎉 by the keyword party', async () => {
    const { trigger } = render({});
    await open(trigger());
    await type('PARTY');
    expect(cell('party popper')?.textContent).toBe('🎉');
  });

  it('says that no emoji matches and offers no button', async () => {
    const { trigger } = render({});
    await open(trigger());
    await type('zzqxj no such emoji');
    expect(picker()?.textContent).toContain('No emoji matches');
    expect(picker()?.querySelectorAll('button')).toHaveLength(0);
  });

  it('moves with the arrow keys and chooses with Return, then closes', async () => {
    const { trigger, onPick } = render({});
    await open(trigger());
    await key(search(), 'ArrowDown');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('grinning face');
    await key(document.activeElement!, 'ArrowRight');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('grinning face with big eyes');
    await key(document.activeElement!, 'Enter');
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith({ char: '😃' });
    expect(picker()).toBeNull();
  });

  it('closes on Escape and returns focus to the trigger', async () => {
    const { trigger, onPick } = render({});
    await open(trigger());
    await key(search(), 'Escape');
    expect(picker()).toBeNull();
    // Radix returns focus after the close, on the next task.
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger()));
    expect(onPick).not.toHaveBeenCalled();
  });

  it('shows the custom section only when custom emoji are passed', async () => {
    const first = render({});
    await open(first.trigger());
    expect(document.querySelector('[role="tab"][aria-label="Custom emoji"]')).toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    const second = render({ custom: [custom('shipit')], accountId: ACCOUNT_A });
    await open(second.trigger());
    expect(document.querySelector('[role="tab"][aria-label="Custom emoji"]')).not.toBeNull();
  });

  it('draws 1,200 custom emoji in pages of 120, and search finds shipit among them', async () => {
    const many = Array.from({ length: 1199 }, (_, i) => custom(`a-${String(i).padStart(4, '0')}`));
    const { trigger, onPick } = render({ custom: [...many, custom('shipit')], accountId: ACCOUNT_A });
    await open(trigger());
    await chooseTab('Custom emoji');
    const section = document.querySelector('[data-section="custom"]')!;
    expect(cells(section)).toHaveLength(120);
    expect(cell('shipit')).toBeUndefined();
    await type('ship');
    expect(cell('shipit')).toBeDefined();
    await act(async () => cell('shipit')!.click());
    expect(onPick).toHaveBeenCalledWith({ custom: 'shipit' });
  });

  it('shows a custom image lazily, an alias as its character and a missing image as a placeholder', async () => {
    const image = '0123456789abcdef0123456789abcdef';
    const { trigger } = render({
      custom: [custom('logo', { image }), custom('yay', { aliasChar: '🎉' }), custom('waiting')],
      accountId: ACCOUNT_A,
    });
    await open(trigger());
    await chooseTab('Custom emoji');
    const img = cell('logo')?.querySelector('img');
    expect(img?.getAttribute('src')).toBe(`brief-emoji://e/${image}`);
    expect(img?.getAttribute('loading')).toBe('lazy');
    expect(cell('yay')?.textContent).toBe('🎉');
    expect(cell('waiting')?.querySelector('img')).toBeNull();
    expect(cell('waiting')?.querySelector('.emoji-picker__placeholder')).not.toBeNull();
    // A custom emoji with no saved image shows its name as visible text.
    expect(cell('waiting')?.textContent).toContain('waiting');
    expect(cell('waiting')?.getAttribute('aria-label')).toBe('waiting');
  });

  it('names the focused or hovered emoji in the preview line', async () => {
    const image = '0123456789abcdef0123456789abcdef';
    const { trigger } = render({ custom: [custom('shipit', { image })], accountId: ACCOUNT_A });
    await open(trigger());
    const preview = (): string => document.querySelector('.emoji-picker__preview')?.textContent ?? '';
    await key(search(), 'ArrowDown');
    expect(preview()).toBe('grinning face');
    await act(async () => {
      cell('grinning face with big eyes')!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(preview()).toBe('grinning face with big eyes');
    await chooseTab('Custom emoji');
    await act(async () => cell('shipit')!.focus());
    expect(preview()).toBe(':shipit:');
  });

  it('lists recent emoji first and leaves out a recent custom emoji of another account', async () => {
    const { trigger } = render({
      custom: [custom('shipit'), custom('party-parrot')],
      accountId: ACCOUNT_A,
      recent: [
        { custom: 'shipit', accountId: ACCOUNT_B },
        { char: '🙏' },
        { custom: 'party-parrot', accountId: ACCOUNT_A },
      ],
    });
    await open(trigger());
    const recent = document.querySelector('[data-section="recent"]')!;
    expect(cells(recent).map((b) => b.getAttribute('aria-label'))).toEqual(['folded hands', 'party-parrot']);
  });

  it('lists no recent custom emoji in a picker without custom emoji', async () => {
    const { trigger } = render({
      recent: [{ char: '🙏' }, { custom: 'shipit', accountId: ACCOUNT_A }],
    });
    await open(trigger());
    const recent = document.querySelector('[data-section="recent"]')!;
    expect(cells(recent).map((b) => b.textContent)).toEqual(['🙏']);
  });
  it('clears the preview line when the search or the tab changes', async () => {
    const { trigger } = render({});
    await open(trigger());
    const preview = (): string => document.querySelector('.emoji-picker__preview')?.textContent ?? '';
    await key(search(), 'ArrowDown');
    expect(preview()).toBe('grinning face');
    await type('party');
    expect(preview()).toBe('');
    await type('');
    await key(search(), 'ArrowDown');
    expect(preview()).not.toBe('');
    await chooseTab('Activities');
    expect(preview()).toBe('');
  });

  it('shows the first category when the custom section goes away while its tab is selected', async () => {
    const onPick = vi.fn();
    const props = { trigger: h('button', { type: 'button', 'data-testid': 'trigger' }, 'Emoji'), onPick };
    act(() => root.render(h(EmojiPicker, { ...props, custom: [custom('shipit')], accountId: ACCOUNT_A })));
    await open(host.querySelector<HTMLButtonElement>('[data-testid="trigger"]')!);
    await chooseTab('Custom emoji');
    expect(cell('shipit')).toBeDefined();
    act(() => root.render(h(EmojiPicker, props)));
    expect(cell('shipit')).toBeUndefined();
    expect(cell('grinning face')?.textContent).toBe('😀');
  });
});

// Value: protects=the DESIGN.md type floor (nothing below 10pt) for the name of a custom emoji whose image is not
// saved yet; fails_when=the placeholder is set below 10pt again or loses its ellipsis; why_new=final review F3;
// seam=none
it('sets the placeholder name at the 10pt floor and keeps its ellipsis', () => {
  const css = readFileSync('src/renderer/src/components/emoji/emojiPicker.css', 'utf8');
  const at = css.indexOf('.emoji-picker__placeholder {');
  expect(at).toBeGreaterThanOrEqual(0);
  const rule = css.slice(at, css.indexOf('}', at));
  expect(rule).toContain('font-size: 10pt;');
  expect(rule).toContain('text-overflow: ellipsis;');
});
