// @vitest-environment jsdom
import React, { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ContextItem } from '../../../../shared/web/types.js';
import { CitationPreviewCard, CitationPreviewProvider, CitationPreviewScope } from './CitationPreview.js';
import { MarkdownViewer, renderMarkdownDocument } from '../markdown/MarkdownViewer.js';
import { setBriefForTests } from '../../lib/brief.js';

const h = React.createElement;
const NOW = Date.UTC(2026, 9, 9, 12);
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
const readingRef = createRef<HTMLDivElement>();
const calls = vi.fn();
function copy(id = 'one', overrides: Partial<ContextItem> = {}): ContextItem {
  return {
    id,
    chatId: 'chat',
    messageId: 'answer',
    contentId: id,
    origin: 'retrieval',
    attachedAt: NOW,
    sourceRemoved: false,
    toolCallId: null,
    sentAs: 'whole',
    entry: {
      contentId: id,
      source: 'gmail',
      title: `Title ${id}`,
      timestamp: NOW,
      context: 'work',
      threadId: null,
      bodyStatus: 'ok',
      deepLink: null,
      participants: [],
      metadataLines: [],
      topics: [],
      bodyMd: '**Frozen** [words](https://remote.test) here.',
    },
    ...overrides,
  };
}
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
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  calls.mockClear();
  setBriefForTests(
    new Proxy(
      {},
      {
        get: (_target, key) => {
          calls(key);
          throw Error('Unexpected IPC');
        },
      },
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const card = (): HTMLElement | null => document.querySelector('[data-testid="citation-preview"]');
const pill = (index = 0): HTMLAnchorElement => host.querySelectorAll<HTMLAnchorElement>('a.citation-chip')[index]!;
const pointer = (element: Element, type: 'over' | 'out'): void => {
  element.dispatchEvent(new PointerEvent(`pointer${type}`, { bubbles: true, pointerType: 'mouse' }));
};
const key = (element: Element, value: string, shiftKey = false): void => {
  element.dispatchEvent(new KeyboardEvent('keydown', { key: value, shiftKey, bubbles: true, cancelable: true }));
};
async function mount(
  items = [copy(), copy('two')],
  branch = 'branch',
  text = '{{cite:content:one}} and {{cite:content:two}} again {{cite:content:one}}',
  hrefOverride?: string,
) {
  const copies = new Map(items.map((item) => [`content:${item.contentId}`, item]));
  const hrefs = new Map(items.map((item) => [`content:${item.contentId}`, `/ask/chat/sources/${item.id}`]));
  if (hrefOverride) hrefs.set('content:one', hrefOverride);
  const document = renderMarkdownDocument(text, {
    streaming: false,
    titleById: new Map(items.map((item) => [`content:${item.contentId}`, item.entry.title ?? 'Source'])),
    hrefById: hrefs,
  });
  await act(async () =>
    root.render(
      h(
        MemoryRouter,
        null,
        h(CitationPreviewProvider, {
          key: branch,
          maps: new Map([['answer', { copies, hrefs }]]),
          readingRef,
          children: h(
            'div',
            { ref: readingRef },
            h(CitationPreviewScope, { answerId: 'answer', copies, children: h(MarkdownViewer, { document }) }),
          ),
        }),
      ),
    ),
  );
}

it('presents bounded, inert frozen text with truthful coverage and no IPC', async () => {
  const item = copy();
  item.sentAs = 'snippet';
  item.sourceRemoved = true;
  item.entry.bodyStatus = 'partial';
  item.entry.timestamp = null;
  item.entry.title = '<script>Title</script>';
  item.entry.place = { sender: null, where: { kind: 'label', label: 'Inbox' }, people: null };
  item.entry.bodyMd =
    '# Readable\n\n**words** [label](https://remote.test) ![photo](https://remote.test/image)\n\n<script>alert(1)</script>\n\n' +
    'more '.repeat(30000);
  await act(async () =>
    root.render(h(MemoryRouter, null, h(CitationPreviewCard, { item, href: '/ask/chat/sources/one', now: NOW }))),
  );
  expect(host.querySelector('h2')?.textContent).toBe('<script>Title</script>');
  expect(host.querySelector('.citation-preview__source')?.textContent).toContain('Gmail › Inbox');
  expect(host.querySelector('.citation-preview__excerpt')?.textContent).toContain('Readable words label');
  expect(host.querySelector('.citation-preview__excerpt')?.textContent?.length).toBeLessThanOrEqual(183);
  expect(host.querySelector('.citation-preview__excerpt')?.textContent).toContain('…');
  expect(host.textContent).toContain('Saved copy · Snippet only');
  expect(host.textContent).toContain('Body status: partial');
  expect(host.textContent).toContain('Live source removed');
  expect(host.textContent).toContain('Date unknown');
  expect(host.querySelector('[data-testid="citation-preview-open"]')?.textContent).toBe('Open saved copy →');
  expect([...host.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
    '/ask/chat/sources/one',
    '/ask/chat/sources/one',
  ]);
  expect(host.querySelector('.citation-preview__excerpt')?.querySelector('script,img,iframe,audio,video')).toBeNull();
  expect(host.querySelector('img')?.getAttribute('src')).not.toContain('remote.test');
  expect(calls).not.toHaveBeenCalled();
});

it('uses the citation chip destination for a frozen messaging preview title and action', async () => {
  const saved = copy('one');
  const item = copy('one', {
    entry: { ...saved.entry, source: 'slack', title: 'Frozen Slack message', bodyStatus: 'partial' },
    sourceRemoved: true,
    sentAs: 'snippet',
  });
  const href = '/ask/chat?thread=one';
  await mount([item], 'branch', '{{cite:content:one}}', href);
  await act(async () => pointer(pill(), 'over'));
  expect(pill().getAttribute('href')).toBe(href);
  expect(card()?.querySelector('[data-testid="citation-preview-title"]')?.getAttribute('href')).toBe(href);
  expect(card()?.querySelector('[data-testid="citation-preview-open"]')?.getAttribute('href')).toBe(href);
  expect(card()?.querySelector('[data-testid="citation-preview-open"]')?.textContent).toBe('Open thread →');
  expect(card()?.textContent).toContain('Frozen Slack message');
  expect(card()?.textContent).toContain('Snippet only');
  expect(card()?.textContent).toContain('Body status: partial');
  expect(card()?.textContent).toContain('Live source removed');
  expect(calls).not.toHaveBeenCalled();
});

it('retains empty/whole and all-day historical evidence without inventing metadata', async () => {
  const item = copy();
  item.entry.bodyMd = '';
  item.entry.bodyStatus = 'source-empty';
  item.entry.allDay = true;
  item.entry.timestamp = Date.UTC(2026, 9, 8);
  item.entry.title = null;
  await act(async () => root.render(h(MemoryRouter, null, h(CitationPreviewCard, { item, href: '/saved', now: NOW }))));
  expect(host.textContent).toContain('No text in saved copy');
  expect(host.textContent).toContain('Whole record');
  expect(host.textContent).toContain('source-empty');
  expect(host.textContent).toContain('Oct 8');
  expect(host.querySelector('h2')?.textContent).toBe('Gmail');
  item.entry.title = '   ';
  await act(async () => root.render(h(MemoryRouter, null, h(CitationPreviewCard, { item, href: '/saved', now: NOW }))));
  expect(host.querySelector('h2')?.textContent).toBe('Gmail');
});

it('reveals immediately without focus theft and keeps the card across its pointer bridge', async () => {
  await mount();
  vi.useFakeTimers();
  await act(async () => pointer(pill(), 'over'));
  expect(card()).not.toBeNull();
  expect(document.activeElement).not.toBe(pill());
  expect(pill().hasAttribute('title')).toBe(false);
  await act(async () => {
    pointer(pill(), 'out');
    vi.advanceTimersByTime(300);
  });
  expect(card()).not.toBeNull();
  await act(async () => {
    pointer(card()!, 'over');
    vi.advanceTimersByTime(500);
  });
  expect(card()).not.toBeNull();
  await act(async () => {
    pointer(card()!, 'out');
    vi.advanceTimersByTime(399);
  });
  expect(card()).not.toBeNull();
  await act(async () => vi.advanceTimersByTime(1));
  expect(card()).toBeNull();
  expect(calls).not.toHaveBeenCalled();
});

it('keeps the card when content shifting back returns the pointer to its citation', async () => {
  await mount();
  vi.useFakeTimers();
  await act(async () => pointer(pill(), 'over'));
  // An element appearing above moves the citation from under a still pointer (pointerout), then that element is
  // removed and the citation moves back. Chromium then sends only a pointerover whose relatedTarget is the removed
  // element's attached parent, with no pointerout from it, so React's enter/leave pairing never reports an enter.
  await act(async () => {
    pill().dispatchEvent(
      new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse', relatedTarget: readingRef.current }),
    );
    vi.advanceTimersByTime(250);
    pill().dispatchEvent(
      new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse', relatedTarget: readingRef.current }),
    );
    vi.advanceTimersByTime(500);
  });
  expect(card()).not.toBeNull();
  await act(async () => {
    pointer(pill(), 'out');
    vi.advanceTimersByTime(400);
  });
  expect(card()).toBeNull();
});

it('replaces occurrences and fences an old dismissal from the new card', async () => {
  await mount();
  vi.useFakeTimers();
  await act(async () => {
    pointer(pill(), 'over');
  });
  await act(async () => {
    pointer(pill(), 'out');
    vi.advanceTimersByTime(200);
    pointer(pill(1), 'over');
  });
  await act(async () => vi.advanceTimersByTime(500));
  expect(document.querySelectorAll('[data-testid="citation-preview"]')).toHaveLength(1);
  expect(card()?.querySelector('h2')?.textContent).toBe('Title two');
  await act(async () => pointer(pill(2), 'over'));
  expect(pill(2).getAttribute('aria-expanded')).toBe('true');
  expect(pill().getAttribute('aria-expanded')).toBe('false');
});

it('holds keyboard focus, permits card entry/return, and suppresses Escape reopening', async () => {
  await mount();
  await act(async () => pill().focus());
  expect(card()).not.toBeNull();
  await act(async () => key(pill(), 'Tab'));
  const action = card()!.querySelector<HTMLAnchorElement>('a')!;
  expect(document.activeElement).toBe(action);
  await act(async () => key(action, 'Tab', true));
  expect(document.activeElement).toBe(pill());
  await act(async () => key(pill(), 'ArrowDown'));
  await act(async () => key(document.activeElement!, 'Escape'));
  expect(card()).toBeNull();
  expect(document.activeElement).toBe(pill());
  await act(async () => key(pill(), 'ArrowDown'));
  expect(card()).not.toBeNull();
  expect(document.activeElement?.getAttribute('data-testid')).toBe('citation-preview-title');
});

it('dismisses when keyboard focus leaves the card and citation', async () => {
  await mount();
  const outside = document.createElement('button');
  document.body.append(outside);
  try {
    await act(async () => pill().focus());
    await act(async () => key(pill(), 'ArrowDown'));
    expect(card()).not.toBeNull();
    await act(async () => outside.focus());
    expect(card()).toBeNull();
    expect(document.activeElement).toBe(outside);
  } finally {
    outside.remove();
  }
});

it('keeps touch inspection open, preserves modified activation and dismisses outside', async () => {
  await mount();
  let prevented = false;
  const click = async (ctrlKey = false) => {
    document.addEventListener(
      'click',
      (event) => {
        prevented = event.defaultPrevented;
        event.preventDefault();
      },
      { once: true },
    );
    await act(async () => {
      pill().dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true }));
      pill().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey }));
    });
  };
  await click();
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(prevented).toBe(true);
  expect(card()).not.toBeNull();
  vi.useFakeTimers();
  await act(async () => {
    pointer(pill(), 'out');
    vi.advanceTimersByTime(800);
  });
  expect(card()).not.toBeNull();
  await click(true);
  expect(prevented).toBe(false);
  vi.useRealTimers();
  await act(async () => {
    document.body.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'mouse', bubbles: true }));
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  expect(card()).toBeNull();
});

it('does not expire a card while its citation has keyboard focus', async () => {
  await mount();
  await act(async () => pill().focus());
  vi.useFakeTimers();
  await act(async () => {
    pointer(pill(), 'out');
    vi.advanceTimersByTime(800);
  });
  expect(card()).not.toBeNull();
});

it('updates a selected copy status without reparsing a memoized answer and rejects invented tokens', async () => {
  const item = copy();
  const hrefs = new Map([['content:one', '/ask/chat/sources/one']]);
  const doc = renderMarkdownDocument(
    '{{cite:content:one}} {{cite:invented}} `{{cite:content:one}}` [{{cite:content:one}}](https://example.com)',
    { streaming: false, titleById: new Map([['content:one', 'One']]), hrefById: hrefs },
  );
  const show = async (selected: ContextItem) => {
    const current = new Map([['content:one', selected]]);
    await act(async () =>
      root.render(
        h(
          MemoryRouter,
          null,
          h(CitationPreviewProvider, {
            maps: new Map([['answer', { copies: current, hrefs }]]),
            readingRef,
            children: h(
              'div',
              { ref: readingRef },
              h(CitationPreviewScope, {
                answerId: 'answer',
                copies: current,
                children: h(MarkdownViewer, { document: doc }),
              }),
            ),
          }),
        ),
      ),
    );
  };
  await show(item);
  await act(async () => pointer(pill(), 'over'));
  expect(host.querySelectorAll('a.citation-chip')).toHaveLength(1);
  await show({ ...item, sourceRemoved: true });
  expect(card()?.textContent).toContain('Live source removed');
  expect(doc.cited).toEqual(['content:one']);
  expect(calls).not.toHaveBeenCalled();
});

it('leaves a linked citation inert when this answer has no matching saved copy', async () => {
  const href = '/ask/chat/sources/one';
  const doc = renderMarkdownDocument('{{cite:content:one}}', {
    streaming: false,
    titleById: new Map([['content:one', 'One']]),
    hrefById: new Map([['content:one', href]]),
  });
  await act(async () =>
    root.render(
      h(
        MemoryRouter,
        null,
        h(CitationPreviewProvider, {
          maps: new Map(),
          readingRef,
          children: h(
            'div',
            { ref: readingRef },
            h(CitationPreviewScope, {
              answerId: 'answer',
              copies: new Map(),
              children: h(MarkdownViewer, { document: doc }),
            }),
          ),
        }),
      ),
    ),
  );
  expect(pill().getAttribute('href')).toBe(href);
  expect(pill().getAttribute('title')).toBe('One');
  expect(pill().hasAttribute('aria-haspopup')).toBe(false);
  await act(async () => {
    pointer(pill(), 'over');
    pill().focus();
  });
  expect(card()).toBeNull();
  expect(calls).not.toHaveBeenCalled();
});

it('cleans up on reading scroll, removed anchor, invalid copy and branch replacement', async () => {
  await mount();
  await act(async () => pointer(pill(), 'over'));
  await act(async () => card()!.querySelector('.citation-preview__content')!.dispatchEvent(new Event('scroll')));
  expect(card()).not.toBeNull();
  await act(async () => readingRef.current!.dispatchEvent(new Event('scroll')));
  expect(card()).toBeNull();
  await act(async () => pointer(pill(), 'over'));
  await act(async () => {
    pill().remove();
  });
  expect(card()).toBeNull();
  // Use a fresh React subtree after deliberate DOM removal.
  await mount([copy(), copy('two')], 'other');
  await act(async () => pointer(pill(), 'over'));
  await mount([copy('two')], 'other');
  expect(card()).toBeNull();
  await act(async () => pointer(pill(), 'over'));
  await mount([copy('two')], 'new-branch');
  expect(card()).toBeNull();
});

it('closes a preview when the saved-copy destination changes under its citation', async () => {
  const items = [copy()];
  const text = '{{cite:content:one}}';
  await mount(items, 'branch', text);
  await act(async () => pointer(pill(), 'over'));
  expect(card()?.querySelector<HTMLAnchorElement>('a')?.getAttribute('href')).toBe('/ask/chat/sources/one');

  await mount(items, 'branch', text, '/ask/chat/sources/replaced');
  expect(card()).toBeNull();
  expect(pill().getAttribute('href')).toBe('/ask/chat/sources/replaced');
  await act(async () => pointer(pill(), 'over'));
  expect(card()?.querySelector<HTMLAnchorElement>('a')?.getAttribute('href')).toBe('/ask/chat/sources/replaced');
  expect(calls).not.toHaveBeenCalled();
});

// Value: protects=a purged citation exposes only its identity and Deleted from Brief, and a Deleted at source copy is
// labelled; fails_when=the card shows a retained title, excerpt, date or saved-copy link; seam=CitationPreviewCard.
it('shows Deleted from Brief with no title, excerpt, date or saved-copy link, and labels a copy deleted at source', async () => {
  const purged = copy('gone', { lifecycle: 'deleted-from-brief' });
  purged.entry.title = 'Retained subject';
  purged.entry.bodyMd = 'retained excerpt';
  await act(async () =>
    root.render(
      h(MemoryRouter, null, h(CitationPreviewCard, { item: purged, href: '/ask/chat/sources/gone', now: NOW })),
    ),
  );
  expect(host.textContent).toContain('Deleted from Brief');
  expect(host.textContent).not.toContain('Retained subject');
  expect(host.textContent).not.toContain('retained excerpt');
  expect(host.textContent).not.toContain('Oct');
  expect(host.querySelectorAll('a')).toHaveLength(0);
  const historical = copy('old', { lifecycle: 'deleted-at-source', sourceRemoved: true });
  await act(async () =>
    root.render(h(MemoryRouter, null, h(CitationPreviewCard, { item: historical, href: '/saved', now: NOW }))),
  );
  expect(host.textContent).toContain('Deleted at source');
  expect(host.textContent).toContain('Title old');
  expect(host.textContent).not.toContain('Live source removed');
  expect(calls).not.toHaveBeenCalled();
});
