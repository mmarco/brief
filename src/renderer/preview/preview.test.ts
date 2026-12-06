// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createPreviewBridge } from './bridge.js';
import { previewHandlers } from './handlers.js';
import { PREVIEW_ROUTES } from './routes.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class Noop {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): [] {
    return [];
  }
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function renderRoute(route: string, readyText?: string): Promise<{ unhandled: string[]; text: string }> {
  vi.resetModules();
  vi.stubGlobal('ResizeObserver', Noop);
  vi.stubGlobal('IntersectionObserver', Noop);
  if (!window.matchMedia) {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      onchange: null,
      dispatchEvent: () => false,
    }));
  }
  const bridge = createPreviewBridge(previewHandlers, { warn: () => {} });
  (window as { brief: unknown }).brief = bridge.api;
  // replaceState fires no hashchange, so a router an earlier test created stays still.
  window.history.replaceState(null, '', `#${route}`);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { App } = await import('../src/App.js');
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(React.createElement(App));
  });
  for (let i = 0; i < 10; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
  if (readyText) {
    await vi.waitFor(
      async () => {
        await act(async () => {});
        expect(container?.textContent).toContain(readyText);
      },
      { timeout: 5_000 },
    );
  }
  return { unhandled: [...bridge.unhandled], text: container.textContent ?? '' };
}

// The first route can load the full renderer module graph on a cold worker.
const PREVIEW_TEST_TIMEOUT = 30_000;

describe('browser preview', () => {
  for (const { path, label } of PREVIEW_ROUTES) {
    it(
      `answers every request ${label} makes and renders it`,
      async () => {
        const { unhandled, text } = await renderRoute(path);
        expect(text).not.toContain('Brief could not show this page');
        expect(unhandled).toEqual([]);
      },
      PREVIEW_TEST_TIMEOUT,
    );
  }
});

// Value: protects=a chat history that stays on screen for 200 ms marks its unread messages read through
// `markChatRecords`, and the preview answers it, so `npm run test:storybook` records no "no preview data" failure;
// fails_when=the preview has no `markChatRecords` handler, so the request stays pending and whichever story with an
// unread chat message stays rendered past 200 ms fails; why_new=the Storybook check failed one story per run on
// v1.96.0.0; seam=the route tests stop after 200 ms of waiting, so they do not reach the timer
describe('browser preview chat read marking', () => {
  it('answers the automatic read marking of displayed chat messages', async () => {
    const bridge = createPreviewBridge(previewHandlers, { warn: () => {} });
    await expect(bridge.api.markChatRecords(['preview-chat-1'], true)).resolves.toBeUndefined();
    expect([...bridge.unhandled]).toEqual([]);
  });
});

// Value: protects=the preview's home page shows the Priorities page with sample priorities in all four quadrants
// (add-inbox-priorities fix-A); fails_when=the preview answers no priorities request, answers an empty list, or drops
// a quadrant's sample; why_new=the home page became Priorities (task 4.5); seam=none
describe('browser preview Priorities', () => {
  it(
    'shows a sample priority in each of the four quadrants',
    async () => {
      const { text } = await renderRoute('/', 'Plan the team offsite');
      for (const sample of [
        'Plan the team offsite',
        'Review the Q1 budget',
        'Book the venue walkthrough',
        'Sort the shared photo folder',
      ])
        expect(text).toContain(sample);
    },
    PREVIEW_TEST_TIMEOUT,
  );
});

// Value: protects=the preview's Starred list follows the narrowed request (move-unread-starred-to-filters 3.5): Unread
// and Starred on list only the unread starred conversation; fails_when=the preview ignores `unread` on Starred, so
// the visual check of both filters on shows the full Starred list; why_new=move-unread-starred-to-filters 3.5
describe('browser preview Starred', () => {
  const unreadSubject = 'Q3 roadmap: final draft for review';

  it(
    'lists every starred conversation',
    async () => {
      const full = await renderRoute('/inbox/starred', unreadSubject);
      expect(full.text).toContain('Lunch today + the deck');
    },
    PREVIEW_TEST_TIMEOUT,
  );

  it(
    'lists only the unread starred conversation with Unread on',
    async () => {
      const narrowed = await renderRoute('/inbox/starred?unread=1', unreadSubject);
      expect(narrowed.text).not.toContain('Lunch today + the deck');
    },
    PREVIEW_TEST_TIMEOUT,
  );
});
