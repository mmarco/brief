// @vitest-environment jsdom
/**
 * SearchBar — search as you type, driven in jsdom with real timers
 * (docs/designs/search-ask-chats.md §4.2). The debounce, code-point and href
 * rules are covered in lib/searchTyping.test.ts and the request rule in
 * lib/singleFlight.test.ts; e2e/increment-3.spec.ts types real keys.
 */

import { ASK_KEY_MISSING_TEXT } from '../../../shared/web/askBackends.js';
import { CURRENT_SOURCE_STATUS } from '../../../shared/web/sourceLifecycle';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation, useNavigate, useNavigationType, type NavigateFunction } from 'react-router-dom';
import { SearchBar } from './SearchBar.js';
import { SEARCH_DEBOUNCE_MS } from '../lib/searchTyping.js';
import { mentionToken } from '../lib/contactMention.js';
import type { SearchResults } from '../../../shared/web/types.js';
import { brief, setBriefForTests } from '../lib/brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const resultsFor = (query: string): SearchResults => ({
  contacts: [
    {
      id: `c-${query}`,
      displayName: `Contact for ${query}`,
      avatarUri: null,
      lastInteractionAt: null,
      contentCount: 1,
    },
  ],
  contentStatus: 'ok',
});

let container: HTMLDivElement;
let root: Root;
let calls: string[];
let respond: (query: string) => Promise<SearchResults>;
let navigate: NavigateFunction | null;

function Probe(): React.ReactElement {
  const loc = useLocation();
  const navigationType = useNavigationType();
  navigate = useNavigate();
  return React.createElement(
    'output',
    { 'data-testid': 'location', 'data-navigation-type': navigationType },
    loc.pathname + loc.search,
  );
}

function mount(path: string): void {
  act(() => {
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [path] },
        React.createElement(SearchBar),
        React.createElement(Probe),
      ),
    );
  });
}

const input = (): HTMLInputElement => container.querySelector<HTMLInputElement>('.search-bar__input')!;
const dropdown = (): Element | null => container.querySelector('.search-bar__dropdown');
const probe = (): Element => container.querySelector('[data-testid="location"]')!;
const currentLocation = (): string | null => probe().textContent;
const statusText = (): string | null => container.querySelector('[data-testid="search-status"]')?.textContent ?? null;

function setValue(text: string): void {
  // React tracks an input's value; set it through the native setter so the
  // `input` event is seen as a change.
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), text);
}

function type(text: string): void {
  act(() => {
    setValue(text);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function settle(ms = 0): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

const afterDebounce = (): Promise<void> => settle(SEARCH_DEBOUNCE_MS + 60);

/** Replies wait for the test to release them, by query. */
function holdReplies(): Map<string, (r: SearchResults) => void> {
  const pending = new Map<string, (r: SearchResults) => void>();
  respond = (query) => new Promise((resolve) => pending.set(query, resolve));
  return pending;
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  calls = [];
  navigate = null;
  respond = async (query) => resultsFor(query);
  setBriefForTests({
    onlineDriveSearch: async () => ({ status: 'not-connected', hits: [] }),
    cancelOnlineDriveSearch: async () => undefined,
    cancelDriveHit: async () => undefined,
    search: (query: string) => {
      calls.push(query);
      return respond(query);
    },
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('SearchBar', () => {
  it('keeps the Search route query in its field and refines the URL without a preview dropdown', async () => {
    mount('/search?q=anna&in=mail');
    expect(input().value).toBe('anna');
    expect(dropdown()).toBeNull();
    type('anna lopez');
    await afterDebounce();
    expect(currentLocation()).toBe('/search?q=anna%20lopez&in=mail');
    expect(dropdown()).toBeNull();
    expect(calls).toEqual([]);
  });

  it('keeps the source tab and drops a stale chat link as the Search query changes', async () => {
    mount('/search?q=anna&chat=chat-9&in=notes');
    type('anna lopez');
    await afterDebounce();
    expect(currentLocation()).toBe('/search?q=anna%20lopez&in=notes');
  });

  it('does not lose a keystroke typed while the previous URL replacement renders', async () => {
    mount('/search?q=anna');
    type('anna lopez');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, SEARCH_DEBOUNCE_MS + 30));
      setValue('anna lopez x');
      input().dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(input().value).toBe('anna lopez x');
    await afterDebounce();
    expect(currentLocation()).toBe('/search?q=anna%20lopez%20x');
  });

  it('clears pending Search typing before it can replace the current query', async () => {
    mount('/search?q=anna&chat=chat-9&in=mail');
    const native = input();
    type('new query');
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Clear search"]')!.click());
    expect(input()).toBe(native);
    expect(input().value).toBe('');
    expect(currentLocation()).toBe('/search?q=anna&chat=chat-9&in=mail');
    await afterDebounce();
    expect(currentLocation()).toBe('/search?q=&in=mail');
  });

  it('restores the Search field from navigation and keeps composition out of the URL until commit', async () => {
    mount('/search?q=anna');
    await act(async () => navigate!('/search?q=bob'));
    expect(input().value).toBe('bob');
    await act(() => input().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })));
    type('日本語');
    await afterDebounce();
    expect(currentLocation()).toBe('/search?q=bob');
    await act(async () => {
      input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    });
    await act(() => input().dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
    await afterDebounce();
    expect(currentLocation()).toBe('/search?q=%E6%97%A5%E6%9C%AC%E8%AA%9E');
  });

  it('opens the Assistant dock from Search without changing the results address', async () => {
    const askSend = vi.fn(async () => ({ chatId: 'chat-1', userMessageId: 'u', assistantMessageId: 'a' }));
    Object.assign(brief(), { askSend });
    mount('/search?q=offsite%20budget');
    await act(async () => {
      input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    });
    expect(askSend).toHaveBeenCalledTimes(1);
    expect(askSend).toHaveBeenCalledWith({ chatId: null, parentMessageId: null, question: 'offsite budget' });
    expect(currentLocation()).toBe('/search?q=offsite%20budget');
    expect(dropdown()).toBeNull();
  });

  it('keeps one Search field focused by the keyboard shortcut and clears within its source tab', async () => {
    mount('/search?q=anna&in=mail');
    await act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true })));
    expect(document.activeElement).toBe(input());
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Clear search"]')!.click());
    expect(input().value).toBe('');
    expect(document.activeElement).toBe(input());
    await afterDebounce();
    expect(currentLocation()).toBe('/search?q=&in=mail');
    expect(dropdown()).toBeNull();
  });

  const footerButtons = () =>
    Array.from(container.querySelectorAll<HTMLButtonElement>('[data-testid="search-footer"] button'));

  it('footer actions keep native names/order and All results uses current typing rather than the displayed rows', async () => {
    const askSend = vi.fn();
    Object.assign(brief(), { askSend });
    mount('/contacts');
    type('anna');
    await afterDebounce();
    const buttons = footerButtons();
    expect(buttons).toHaveLength(2);
    expect(buttons.map((button) => button.type)).toEqual(['button', 'button']);
    expect(buttons.map((button) => button.lastChild?.textContent)).toEqual(['All results', 'Ask Brief']);
    for (const button of buttons) {
      expect(button.querySelector('kbd')?.getAttribute('aria-hidden')).toBe('true');
      button.focus();
      button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    }
    expect(askSend).not.toHaveBeenCalled();
    type('  current query ');
    expect(dropdown()?.textContent).toContain('Contact for anna');
    act(() => buttons[0]!.click());
    expect(currentLocation()).toBe('/search?q=current%20query%20');
    expect(dropdown()).toBeNull();
    await afterDebounce();
    expect(calls).toEqual(['anna']);
    expect(askSend).not.toHaveBeenCalled();
  });

  it('the Ask footer sends the current question once while pending without a new disable policy', async () => {
    let finish!: (value: { chatId: string; userMessageId: string; assistantMessageId: string }) => void;
    const askSend = vi.fn(
      () =>
        new Promise<{ chatId: string; userMessageId: string; assistantMessageId: string }>((resolve) => {
          finish = resolve;
        }),
    );
    Object.assign(brief(), { askSend });
    mount('/contacts');
    type('anna');
    await afterDebounce();
    type('  current question  ');
    const ask = footerButtons()[1]!;
    act(() => {
      ask.click();
      ask.click();
      ask.click();
    });
    expect(ask.disabled).toBe(false);
    expect(askSend).toHaveBeenCalledTimes(1);
    expect(askSend).toHaveBeenCalledWith({ chatId: null, parentMessageId: null, question: 'current question' });
    expect(currentLocation()).toBe('/contacts');
    expect(dropdown()).not.toBeNull();
    await act(async () => finish({ chatId: 'chat-pilot', userMessageId: 'u', assistantMessageId: 'a' }));
    expect(currentLocation()).toBe('/contacts');
    expect(dropdown()).toBeNull();
  });

  it('the Ask footer retains a missing-key refusal and Settings link until typing clears it', async () => {
    const askSend = vi.fn(async () => {
      throw new Error('ask-key-missing-llmapi');
    });
    Object.assign(brief(), { askSend });
    mount('/contacts');
    type('budget');
    await afterDebounce();
    await act(async () => footerButtons()[1]!.click());
    expect(askSend).toHaveBeenCalledTimes(1);
    expect(currentLocation()).toBe('/contacts');
    expect(dropdown()).not.toBeNull();
    const alert = container.querySelector('[data-testid="search-bar-ask-error"]')!;
    expect(alert.textContent).toBe(`${ASK_KEY_MISSING_TEXT.llmapi} Settings`);
    expect(alert.querySelector('a')?.getAttribute('href')).toBe('/settings/search-and-assistant?tab=ai-provider');
    footerButtons()[0]!.focus();
    expect(askSend).toHaveBeenCalledTimes(1);
    type('budget revised');
    expect(container.querySelector('[data-testid="search-bar-ask-error"]')).toBeNull();
  });

  it('a stale footer keeps the distinct below-two-character All results and Ask rules', async () => {
    const askSend = vi.fn();
    Object.assign(brief(), { askSend });
    mount('/contacts');
    type('budget');
    await afterDebounce();
    type('a');
    act(() => footerButtons()[0]!.click());
    expect(currentLocation()).toBe('/contacts');
    await act(async () => footerButtons()[1]!.click());
    expect(currentLocation()).toBe('/contacts');
    expect(askSend).not.toHaveBeenCalled();
  });
  // Value: protects=automatic Drive matches appear in the persistent search dropdown after its online debounce; fails_when=only the full Search page starts the online leg and dropdown silently omits remote matches; why_new=existing dropdown tests exercise local results only; seam=none
  it('shows online Drive matches in the persistent dropdown', async () => {
    const onlineDriveSearch = vi.fn(async () => ({
      status: 'ok' as const,
      hits: [
        {
          accountId: 'drive-a',
          fileId: 'remote-plan',
          recordId: null,
          title: 'Remote quarterly plan',
          mimeType: 'application/vnd.google-apps.document',
          webViewLink: 'https://drive.google.com/file/d/remote-plan/view',
          ownerNames: ['Priya Shah'],
          modifiedAt: null,
        },
      ],
    }));
    Object.assign(brief(), { onlineDriveSearch });
    mount('/contacts');
    type('quarterly');
    await afterDebounce();
    await settle(350);
    expect(onlineDriveSearch).toHaveBeenCalledWith('quarterly');
    expect(dropdown()?.textContent).toContain('Remote quarterly plan');
    // It is a Content row, with no separate section.
    expect(dropdown()?.textContent).not.toContain('Online Google Drive matches');
    expect(dropdown()?.querySelector('[data-testid="search-online-drive"]')).not.toBeNull();
  });
  // Value: protects=the dropdown announces a Drive query and keeps its matches while local search is pending or failed; fails_when=the disclosure or rows render only with local results; why_new=the other Drive test answers local search first; seam=none
  it('announces the Drive query while local search is pending', async () => {
    // Local replies are held, so local search stays pending.
    holdReplies();
    let finishDrive!: (v: unknown) => void;
    Object.assign(brief(), {
      onlineDriveSearch: () =>
        new Promise((resolve) => {
          finishDrive = resolve;
        }),
    });
    mount('/contacts');
    type('quarterly');
    await afterDebounce();
    await settle(350);
    expect(dropdown()?.textContent).toContain('Searching…');
    expect(dropdown()?.textContent).toContain('Drive matches come from Google');
    await act(async () =>
      finishDrive({
        status: 'ok',
        hits: [
          {
            accountId: 'a',
            fileId: 'f',
            recordId: null,
            title: 'Remote quarterly plan',
            mimeType: 'x',
            webViewLink: 'https://drive.google.com/f',
            ownerNames: [],
            modifiedAt: null,
          },
        ],
      }),
    );
  });

  it('shows Drive matches, and says local search is unavailable, when local search fails', async () => {
    respond = async () => {
      throw new Error('worker down');
    };
    Object.assign(brief(), {
      onlineDriveSearch: async () => ({
        status: 'ok',
        hits: [
          {
            accountId: 'a',
            fileId: 'f',
            recordId: null,
            title: 'Remote quarterly plan',
            mimeType: 'x',
            webViewLink: 'https://drive.google.com/f',
            ownerNames: [],
            modifiedAt: null,
          },
        ],
      }),
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mount('/contacts');
    type('quarterly');
    await afterDebounce();
    await settle(350);
    expect(dropdown()?.querySelector('[data-testid="search-online-drive"]')?.textContent).toContain(
      'Remote quarterly plan',
    );
    expect(dropdown()?.querySelector('[data-testid="search-local-unavailable"]')).not.toBeNull();
    warn.mockRestore();
  });

  it('searches once typing pauses, with leading spaces dropped, and stays on the page', async () => {
    mount('/contacts');
    type('an');
    await settle(SEARCH_DEBOUNCE_MS / 3);
    type('  anna ');
    await settle(SEARCH_DEBOUNCE_MS / 3);
    expect(calls).toEqual([]);

    await afterDebounce();
    // The trailing space goes too: it finishes the last word for toQmdQuery (D20).
    expect(calls).toEqual(['anna ']);
    expect(dropdown()?.textContent).toContain('Contact for anna');
    expect(currentLocation()).toBe('/contacts');
  });

  it('typing metadata words searches them as text (basic-rag-search; question filters are gone since mcp-tool-ask)', async () => {
    mount('/contacts');
    act(() => {
      input().dispatchEvent(new FocusEvent('focus'));
    });
    type('from anna last week');
    await afterDebounce();
    expect(calls).toEqual(['from anna last week']);
    expect(container.querySelector('[data-testid="query-filters"]')).toBeNull();
  });

  it('opens the dropdown on Home too (D18)', async () => {
    mount('/');
    type('anna');
    await afterDebounce();
    expect(calls).toEqual(['anna']);
    expect(dropdown()?.textContent).toContain('Contact for anna');
    expect(currentLocation()).toBe('/');
  });

  it('fewer than 2 code points never searches, and closes an open dropdown (D32)', async () => {
    mount('/contacts');
    for (const one of ['a', ' a ', 'é', '👍']) {
      type(one);
      await afterDebounce();
    }
    expect(calls).toEqual([]);
    expect(dropdown()).toBeNull();

    type('中文');
    await afterDebounce();
    expect(calls).toEqual(['中文']);
    expect(dropdown()).not.toBeNull();

    type('中');
    await afterDebounce();
    expect(calls).toEqual(['中文']);
    expect(dropdown()).toBeNull();
  });

  it('Enter with no row highlighted opens /search for the typed text and sends no question (search-ask-together)', async () => {
    const askSend = vi.fn();
    Object.assign(brief(), { askSend });
    mount('/');
    type('anna');
    await afterDebounce();
    expect(calls).toEqual(['anna']);
    act(() => {
      input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(currentLocation()).toBe('/search?q=anna');
    expect(dropdown()).toBeNull();
    expect(askSend).not.toHaveBeenCalled();
    expect(container.querySelector('form')).toBeNull();
  });

  it('Enter below two characters opens nothing', async () => {
    mount('/contacts');
    type('a');
    act(() => {
      input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(currentLocation()).toBe('/contacts');
  });

  it('arrow keys highlight rows and Enter opens the highlighted one', async () => {
    respond = async (query) => ({
      ...resultsFor(query),
      sourceHits: [
        {
          recordId: 'gmail:one',
          accountId: 'a',
          source: 'gmail',
          kind: 'content',
          revision: 1,
          title: 'One',
          timestamp: null,
          context: 'work',
          bodyStatus: 'ok',
          allDay: false,
          snippet: 'anna one',
          score: 1,
          matchedBy: 'lexical',
          version: null,
          sourceStatus: CURRENT_SOURCE_STATUS,
          place: null,
        },
      ],
    });
    mount('/contacts');
    type('anna');
    await afterDebounce();
    const key = (k: string) =>
      act(() => {
        input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
      });
    key('ArrowDown');
    expect(input().getAttribute('aria-activedescendant')).toBe('search-option-0');
    expect(container.querySelector('#search-option-0')?.getAttribute('aria-selected')).toBe('true');
    key('ArrowDown');
    key('ArrowDown');
    expect(input().getAttribute('aria-activedescendant')).toBe('search-option-1');
    key('Enter');
    expect(currentLocation()).toBe('/content/gmail%3Aone');
    expect(dropdown()).toBeNull();
  });

  it('shows at most three People chips, then "+N"; arrows reach the chips and "+N", and Enter on it opens /search (add-search-source-filters)', async () => {
    const person = (n: number) => ({
      id: `c${n}`,
      displayName: `Ana ${n}`,
      avatarUri: null,
      lastInteractionAt: null,
      contentCount: n,
    });
    respond = async () => ({
      contentStatus: 'ok',
      contacts: [1, 2, 3, 4].map(person),
      sourceHits: [
        {
          recordId: 'gmail:one',
          accountId: 'a',
          source: 'gmail',
          kind: 'content',
          revision: 1,
          title: 'One',
          timestamp: null,
          context: 'work',
          bodyStatus: 'ok',
          allDay: false,
          snippet: 'ana one',
          score: 1,
          matchedBy: 'lexical',
          version: null,
          sourceStatus: CURRENT_SOURCE_STATUS,
          place: null,
        },
      ],
    });
    mount('/contacts');
    type('ana');
    await afterDebounce();
    expect(
      [...container.querySelectorAll('[data-testid="search-person"]')].map(
        (c) => c.querySelector('.search-person__name')!.textContent,
      ),
    ).toEqual(['Ana 1', 'Ana 2', 'Ana 3']);
    expect(container.querySelector('[data-testid="search-people-more"]')!.textContent).toBe('+1');
    const key = (k: string) =>
      act(() => {
        input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
      });
    for (let i = 0; i < 4; i++) key('ArrowDown');
    expect(input().getAttribute('aria-activedescendant')).toBe('search-option-3');
    expect(container.querySelector('#search-option-3')!.getAttribute('data-testid')).toBe('search-people-more');
    key('ArrowDown');
    expect(container.querySelector('#search-option-4')!.getAttribute('href')).toBe('/content/gmail%3Aone');
    key('ArrowUp');
    key('Enter');
    expect(currentLocation()).toBe('/search?q=ana');
    expect(dropdown()).toBeNull();
  });

  it('a click on "+N" opens /search for the typed text', async () => {
    respond = async () => ({
      contentStatus: 'ok',
      contacts: [1, 2, 3, 4, 5].map((n) => ({
        id: `c${n}`,
        displayName: `Bo ${n}`,
        avatarUri: null,
        lastInteractionAt: null,
        contentCount: 1,
      })),
      sourceHits: [],
    });
    mount('/');
    type('bo');
    await afterDebounce();
    expect(container.querySelector('[data-testid="search-people-more"]')!.textContent).toBe('+2');
    act(() => container.querySelector<HTMLButtonElement>('[data-testid="search-people-more"]')!.click());
    expect(currentLocation()).toBe('/search?q=bo');
  });

  it('⌘↵ sends the typed text to Ask once and opens the chat (search-ask-together)', async () => {
    const askSend = vi.fn(async () => ({ chatId: 'chat-1', userMessageId: 'u', assistantMessageId: 'a' }));
    Object.assign(brief(), { askSend });
    mount('/contacts');
    type('offsite budget');
    await afterDebounce();
    await act(async () => {
      input().dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }),
      );
    });
    expect(askSend).toHaveBeenCalledTimes(1);
    expect(askSend).toHaveBeenCalledWith({ chatId: null, parentMessageId: null, question: 'offsite budget' });
    expect(currentLocation()).toBe('/contacts');
  });

  it('a refused ⌘↵ keeps the dropdown and says why', async () => {
    Object.assign(brief(), {
      askSend: async () => {
        throw new Error('DB not open');
      },
    });
    mount('/contacts');
    type('budget');
    await afterDebounce();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="search-footer"] button:nth-child(2)')!.click();
    });
    expect(currentLocation()).toBe('/contacts');
    expect(dropdown()?.querySelector('[role="alert"]')?.textContent).toContain('DB not open');
  });

  // Value: protects=REV-24 on ⌘↵, a missing key shows the guidance in the open dropdown and never navigates or creates a chat; fails_when=the dropdown closes, navigates or shows the raw code; why_new=GAP-11; seam=SearchBar ask callback
  it('⌘↵ with a missing key shows guidance in the dropdown and does not navigate', async () => {
    Object.assign(brief(), {
      askSend: async () => {
        throw new Error(
          "Error invoking remote method 'brief:askSend': AskBackendUnconfiguredError: ask-key-missing-llmapi",
        );
      },
    });
    mount('/contacts');
    type('offsite budget');
    await afterDebounce();
    await act(async () => {
      input().dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }),
      );
    });
    expect(currentLocation()).toBe('/contacts');
    const alert = dropdown()?.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe(`${ASK_KEY_MISSING_TEXT.llmapi} Settings`);
    expect(alert?.querySelector('a')?.getAttribute('href')).toBe('/settings/search-and-assistant?tab=ai-provider');
  });

  it('shows Searching… until the first reply arrives', async () => {
    const pending = holdReplies();
    mount('/contacts');
    type('anna');
    await afterDebounce();
    expect(dropdown()?.textContent).toContain('Searching…');
    await act(async () => pending.get('anna')!(resultsFor('anna')));
    expect(dropdown()?.textContent).toContain('Contact for anna');
  });

  it('sends one search at a time: a reply for a query typed past is dropped, and only the newest is sent next (D30)', async () => {
    const pending = holdReplies();
    mount('/contacts');
    type('first');
    await afterDebounce();
    type('second');
    await afterDebounce();
    type('third');
    await afterDebounce();
    expect(calls).toEqual(['first']);

    await act(async () => pending.get('first')!(resultsFor('first')));
    expect(calls).toEqual(['first', 'third']);
    expect(dropdown()?.textContent).toContain('Searching…');

    await act(async () => pending.get('third')!(resultsFor('third')));
    expect(dropdown()?.textContent).toContain('Contact for third');
    expect(dropdown()?.textContent).not.toContain('Contact for first');
  });

  it('keeps the rows on screen until the newest reply lands', async () => {
    const pending = holdReplies();
    mount('/contacts');
    type('anna');
    await afterDebounce();
    await act(async () => pending.get('anna')!(resultsFor('anna')));

    type('anna lopez');
    await afterDebounce();
    expect(calls).toEqual(['anna', 'anna lopez']);
    expect(dropdown()?.textContent).toContain('Contact for anna');
    expect(dropdown()?.textContent).not.toContain('Searching…');

    await act(async () => pending.get('anna lopez')!(resultsFor('anna lopez')));
    expect(dropdown()?.textContent).toContain('Contact for anna lopez');
  });

  it('nothing searches during an IME composition; the committed text does', async () => {
    mount('/contacts');
    act(() => {
      input().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    });
    type('にほ');
    await afterDebounce();
    type('にほん');
    await afterDebounce();
    expect(calls).toEqual([]);

    act(() => {
      setValue('日本');
      input().dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '日本' }));
    });
    await afterDebounce();
    expect(calls).toEqual(['日本']);
  });

  it("the footer's All results opens /search with the query and closes the dropdown", async () => {
    mount('/contacts');
    type('q3 launch');
    await afterDebounce();
    expect(container.querySelector('.search-panel__expand')).toBeNull();
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="search-footer"] button')!.click();
    });
    expect(currentLocation()).toBe('/search?q=q3%20launch');
    expect(document.activeElement).toBe(input());
    expect(dropdown()).toBeNull();
  });

  it('a route change closes the dropdown, drops a reply on its way, and cancels a keystroke still waiting', async () => {
    const pending = holdReplies();
    mount('/ask');
    type('anna');
    await afterDebounce();
    expect(dropdown()).not.toBeNull();

    await act(async () => {
      navigate!('/contacts');
    });
    await act(async () => pending.get('anna')!(resultsFor('anna')));
    expect(dropdown()).toBeNull();

    type('bob');
    await act(async () => {
      navigate!('/ask');
    });
    await afterDebounce();
    expect(calls).toEqual(['anna']);
    expect(dropdown()).toBeNull();
  });

  it('Esc dismisses the dropdown', async () => {
    mount('/contacts');
    type('anna');
    await afterDebounce();
    expect(dropdown()).not.toBeNull();
    act(() => {
      input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(dropdown()).toBeNull();
  });

  it('a pointerdown outside dismisses the dropdown, one inside does not', async () => {
    mount('/contacts');
    type('anna');
    await afterDebounce();
    act(() => {
      dropdown()!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(dropdown()).not.toBeNull();
    act(() => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(dropdown()).toBeNull();
  });

  it('a route change forgets the rows, so the dropdown never reopens on rows from before', async () => {
    const pending = holdReplies();
    mount('/contacts');
    type('invoice');
    await afterDebounce();
    await act(async () => pending.get('invoice')!(resultsFor('invoice')));
    expect(dropdown()?.textContent).toContain('Contact for invoice');

    await act(async () => {
      navigate!('/settings');
    });
    type('invoices');
    await afterDebounce();
    expect(dropdown()?.textContent).toContain('Searching…');
    expect(dropdown()?.textContent).not.toContain('Contact for invoice');
  });
});

describe('SearchBar — below two characters, and failures', () => {
  it('going below 2 characters drops a reply on its way, so the next search shows Searching…, not the old rows', async () => {
    const pending = holdReplies();
    mount('/contacts');
    type('anna');
    await afterDebounce();
    expect(calls).toEqual(['anna']);

    type('a');
    await afterDebounce();
    expect(dropdown()).toBeNull();
    await act(async () => pending.get('anna')!(resultsFor('anna')));
    expect(dropdown()).toBeNull();

    type('bob');
    await afterDebounce();
    expect(calls).toEqual(['anna', 'bob']);
    expect(dropdown()?.textContent).toContain('Searching…');
    expect(dropdown()?.textContent).not.toContain('Contact for anna');
  });

  it('All results does nothing while the typed text is below 2 characters', async () => {
    mount('/contacts');
    type('anna');
    await afterDebounce();
    // Before the debounce fires the dropdown, and its footer, are still open.
    type('a');
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="search-footer"] button')!.click();
    });
    expect(currentLocation()).toBe('/contacts');
    expect(dropdown()).not.toBeNull();
  });
  it('a failed search is logged, never thrown, and the next query still goes out', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      respond = () => Promise.reject(new Error('DB not open'));
      mount('/contacts');
      type('anna');
      await afterDebounce();
      expect(calls).toEqual(['anna']);
      expect(warn).toHaveBeenCalledWith('[search] IPC failed:', expect.any(Error));
      expect(dropdown()?.textContent).not.toContain('Contact for anna');
      expect(dropdown()?.textContent).toContain('Search is unavailable');
      expect(dropdown()?.textContent).not.toContain('Searching…');

      respond = async (query) => resultsFor(query);
      type('bob');
      await afterDebounce();
      expect(calls).toEqual(['anna', 'bob']);
      expect(dropdown()?.textContent).toContain('Contact for bob');
    } finally {
      warn.mockRestore();
    }
  });
});

describe('SearchBar — a newer search that fails', () => {
  it('keeps the rows on screen, and the status line says the search failed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      mount('/contacts');
      type('anna');
      await afterDebounce();
      expect(dropdown()?.textContent).toContain('Contact for anna');

      respond = () => Promise.reject(new Error('DB not open'));
      type('anna lopez');
      await afterDebounce();
      expect(dropdown()?.textContent).toContain('Contact for anna');
      expect(statusText()).toBe('Search is unavailable');

      respond = async (query) => resultsFor(query);
      type('anna lo');
      await afterDebounce();
      expect(statusText()).toBe('');
      expect(dropdown()?.textContent).toContain('Contact for anna lo');
    } finally {
      warn.mockRestore();
    }
  });
});

describe('SearchBar inline Contact chip (inline-contact-mention-pill)', () => {
  const token = mentionToken('Eduardo Milagre');

  beforeEach(() => {
    Object.assign(brief(), {
      listContactsPage: vi.fn(async ({ query }: { query: string }) => ({
        items: 'eduardo milagre'.startsWith(query.toLowerCase())
          ? [{ id: 'c-eduardo', displayName: 'Eduardo Milagre' }]
          : [],
      })),
      getContact: vi.fn(async () => null),
    });
  });

  async function pickEduardo(text: string, caret: number): Promise<void> {
    act(() => {
      setValue(text);
      input().setSelectionRange(caret, caret);
      input().dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle(150);
    await act(async () => {
      input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await settle();
  }

  it('keeps the top-bar chip where @ was typed', async () => {
    mount('/inbox');
    await pickEduardo('what did I talk to @edu about?', 23);
    expect(input().value).toBe(`what did I talk to ${token} about?`);
    expect(container.querySelector('.search-bar__control [data-testid="contact-mention"]')).not.toBeNull();
    expect(input().selectionStart).toBe(19 + token.length);
  });

  it('asks with the mention where it was typed', async () => {
    const askSend = vi.fn(async () => ({ chatId: 'chat-1', userMessageId: 'u', assistantMessageId: 'a' }));
    Object.assign(brief(), { askSend });
    mount('/inbox');
    await pickEduardo('what did I talk to @edu about?', 23);
    await act(async () => {
      input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    });
    expect(askSend).toHaveBeenCalledWith(
      expect.objectContaining({
        question: 'what did I talk to @Eduardo Milagre about?',
        mention: { contactId: 'c-eduardo', start: 19, end: 35 },
      }),
    );
  });

  it('keeps the Contact reference on the chip when text before it changes', async () => {
    mount('/inbox');
    await pickEduardo('what did I talk to @edu about?', 23);
    type(input().value.slice(5));
    expect(input().value).toBe(`did I talk to ${token} about?`);
    await act(async () => {
      input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(currentLocation()).toBe('/search?q=did%20I%20talk%20to%20%20about%3F&contact=c-eduardo&contactAt=14');
  });
});

describe('Search page inline Contact chip (inline-contact-mention-pill)', () => {
  const token = mentionToken('Dan Sopel');

  beforeEach(() => {
    Object.assign(brief(), {
      getContact: vi.fn(async () => ({ displayName: 'Dan Sopel', identifiers: [] })),
      listContactsPage: vi.fn(async () => ({ items: [] })),
    });
  });

  it('shows the chip at the address position and follows Back and Forward', async () => {
    mount('/search?q=planning%20notes&contact=c1&contactAt=9');
    await settle();
    expect(input().value).toBe(`planning ${token}notes`);
    await act(async () => navigate!('/search?q=planning%20notes&contact=c1&contactAt=0'));
    await settle();
    expect(input().value).toBe(`${token}planning notes`);
  });

  it('keeps the chip on the same words when text before it changes', async () => {
    mount('/search?q=planning%20notes&contact=c1&contactAt=9');
    await settle();
    type(input().value.slice(4));
    expect(input().value).toBe(`ning ${token}notes`);
    await afterDebounce();
    expect(currentLocation()).toBe('/search?q=ning%20notes&contact=c1&contactAt=5');
    expect(input().value).toBe(`ning ${token}notes`);
  });

  it('removes the Contact from the address with the chip remove control', async () => {
    mount('/search?q=planning%20notes&contact=c1&contactAt=9');
    await settle();
    const remove = container.querySelector<HTMLButtonElement>('button[aria-label="Remove @Dan Sopel"]')!;
    await act(async () => remove.click());
    expect(input().value).toBe('planning notes');
    expect(currentLocation()).toBe('/search?q=planning%20notes');
  });
});
