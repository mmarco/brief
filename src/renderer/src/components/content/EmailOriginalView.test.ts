// @vitest-environment jsdom
/**
 * The original email view (native-email-rendering D1, D6, D7): a script-free srcdoc frame, links only through main's
 * openExternal, the frame sized to its content, the grant released when the email leaves, and the Markdown body when
 * main prepares none.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EmailOriginalView } from './EmailOriginalView.js';
import { setBriefForTests } from '../../lib/brief.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const GRANT = 'a'.repeat(64);
let container: HTMLDivElement;
let root: Root;
const openExternal = vi.fn(async () => undefined);
const releaseEmailOriginal = vi.fn(async () => undefined);
const emailOriginal = vi.fn(async (id: string) =>
  id === 'html'
    ? {
        html: '<!doctype html><html><body><p>Statement</p><a id="ok" href="https://www.example.org/x">Check</a><a id="js" href="javascript:alert(1)">bad</a></body></html>',
        grant: GRANT,
        frameName: 'brief-email-test',
        inlineAttachmentIds: ['att-logo'],
      }
    : null,
);

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  setBriefForTests({ openExternal, emailOriginal, releaseEmailOriginal } as never);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

const render = async (recordId: string, onInlineAttachments?: (ids: string[]) => void) => {
  await act(async () => {
    root.render(
      React.createElement(EmailOriginalView, {
        recordId,
        fallback: React.createElement('p', { 'data-testid': 'markdown' }, 'Markdown body'),
        onInlineAttachments,
      }),
    );
  });
  await act(async () => new Promise((r) => setTimeout(r, 30)));
};

it('has sandbox exactly allow-same-origin and reports the inline parts it shows', async () => {
  const used = vi.fn();
  await render('html', used);
  const frame = container.querySelector('iframe')!;
  expect(frame.getAttribute('sandbox')).toBe('allow-same-origin');
  expect(frame.getAttribute('srcdoc')).toContain('Statement');
  expect(container.querySelector('[data-testid="markdown"]')).toBeNull();
  expect(used).toHaveBeenCalledWith(['att-logo']);
});

it('a link click calls openExternal and does not navigate; an unsafe link opens nothing', async () => {
  await render('html');
  const doc = container.querySelector('iframe')!.contentDocument!;
  // jsdom does not parse srcdoc: the prepared links are placed in the frame's document the listeners watch.
  doc.body.innerHTML = '<a id="ok" href="https://www.example.org/x">Check</a><a id="js" href="javascript:alert(1)">bad</a>';
  const ok = new MouseEvent('click', { bubbles: true, cancelable: true });
  doc.getElementById('ok')!.dispatchEvent(ok);
  expect(ok.defaultPrevented).toBe(true);
  expect(openExternal).toHaveBeenCalledWith('https://www.example.org/x');
  const bad = new MouseEvent('click', { bubbles: true, cancelable: true });
  doc.getElementById('js')!.dispatchEvent(bad);
  expect(bad.defaultPrevented).toBe(true);
  expect(openExternal).toHaveBeenCalledTimes(1);
  doc.body.innerHTML = '<a href="http://example.org/mail">Review</a>';
  await act(async () => doc.querySelector('a')!.click());
  expect(document.querySelector('[role=dialog]')?.textContent).toContain('http://example.org/mail');
  expect(openExternal).toHaveBeenCalledTimes(1);
});

it('height follows the content', async () => {
  await render('html');
  const frame = container.querySelector('iframe')!;
  const doc = frame.contentDocument!;
  Object.defineProperty(doc.documentElement, 'scrollHeight', { configurable: true, value: 1395 });
  const img = doc.createElement('img');
  doc.body.appendChild(img);
  img.dispatchEvent(new Event('load'));
  expect(frame.style.height).toBe('1395px');
  // A narrower body can shrink after reflow. The old viewport must not set a floor.
  Object.defineProperty(doc.documentElement, 'scrollHeight', {
    configurable: true,
    get: () => Math.max(420, parseInt(frame.style.height, 10) || 0),
  });
  img.dispatchEvent(new Event('load'));
  expect(frame.style.height).toBe('420px');
});

it('releases the grant when the email leaves the reader', async () => {
  await render('html');
  expect(releaseEmailOriginal).not.toHaveBeenCalled();
  act(() => root.unmount());
  expect(releaseEmailOriginal).toHaveBeenCalledWith(GRANT);
  root = createRoot(container);
});

it('shows the Markdown body when main prepares no original view', async () => {
  await render('text');
  expect(container.querySelector('iframe')).toBeNull();
  expect(container.querySelector('[data-testid="markdown"]')?.textContent).toBe('Markdown body');
});

it('the email page is white in the light and the dark theme', () => {
  const tokens = readFileSync(join(import.meta.dirname, '../../styles/tokens.css'), 'utf8');
  const dark = tokens.slice(tokens.indexOf(".brief-theme[data-theme='dark']"));
  expect(tokens.slice(0, tokens.indexOf(".brief-theme[data-theme='dark']"))).toContain('--brief-email-paper: #ffffff;');
  expect(dark).toContain('--brief-email-paper: #ffffff;');
});

it('a quick selection change releases the first email grant, so none of its images can show in the next one', async () => {
  await render('html');
  expect(releaseEmailOriginal).not.toHaveBeenCalled();
  await render('text');
  expect(releaseEmailOriginal).toHaveBeenCalledWith(GRANT);
  expect(container.querySelector('iframe')).toBeNull();
});

it('a reply that settles after the selection changed is released at once and never shown', async () => {
  let settle!: (value: unknown) => void;
  emailOriginal.mockImplementationOnce(() => new Promise((r) => (settle = r)) as never);
  await render('html');
  await render('text');
  await act(async () =>
    settle({ html: '<p>late</p>', grant: 'b'.repeat(64), frameName: 'brief-email-late', inlineAttachmentIds: [] }),
  );
  expect(releaseEmailOriginal).toHaveBeenCalledWith('b'.repeat(64));
  expect(container.querySelector('iframe')).toBeNull();
});

it('requests only the images the email displays, and a hidden one once a resize shows it', async () => {
  await render('html');
  const doc = container.querySelector('iframe')!.contentDocument!;
  doc.body.innerHTML =
    '<img id="shown" data-brief-src="brief-email-image://g/r0"><img id="hidden" data-brief-src="brief-email-image://g/r1">' +
    '<img id="bad" data-brief-src="https://tracker.example/p.gif">';
  const boxes = new Map<string, number>([
    ['shown', 1],
    ['hidden', 0],
    ['bad', 1],
  ]);
  for (const img of doc.querySelectorAll('img'))
    Object.defineProperty(img, 'getClientRects', { configurable: true, value: () => ({ length: boxes.get(img.id) }) });
  doc.body.appendChild(doc.createElement('img')).dispatchEvent(new Event('load'));
  expect(doc.getElementById('shown')!.getAttribute('src')).toBe('brief-email-image://g/r0');
  expect(doc.getElementById('hidden')!.hasAttribute('src')).toBe(false);
  expect(doc.getElementById('bad')!.hasAttribute('src')).toBe(false);
  boxes.set('hidden', 1);
  doc.body.appendChild(doc.createElement('img')).dispatchEvent(new Event('load'));
  expect(doc.getElementById('hidden')!.getAttribute('src')).toBe('brief-email-image://g/r1');
});
