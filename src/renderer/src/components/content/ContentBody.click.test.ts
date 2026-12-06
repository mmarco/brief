// @vitest-environment jsdom
/**
 * Links in a body open only through main's allowlisted openExternal, never
 * through window.open or navigation (L4 review F1).
 */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ContentBody } from './ContentBody.js';
import { setBriefForTests } from '../../lib/brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
const openExternal = vi.fn(async () => undefined);
const windowOpen = vi.fn();

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  setBriefForTests({ openExternal });
  Object.assign(window, { open: windowOpen });
});
afterEach(() => {
  container.remove();
  vi.clearAllMocks();
});

it('a safe link calls only brief.openExternal; an unsafe one opens nothing', async () => {
  const root = createRoot(container);
  await act(async () => {
    root.render(
      React.createElement(ContentBody, {
        status: 'ok',
        bodyMd: '[safe](https://example.com/a) and [bad](javascript:alert(1))',
      }),
    );
  });
  const [safe] = [...container.querySelectorAll('button')];
  expect(container.querySelectorAll('button')).toHaveLength(1);
  expect(container.textContent).toContain('bad');
  expect(container.querySelector('a')).toBeNull();
  await act(async () => {
    safe!.click();
  });
  expect(openExternal).toHaveBeenCalledTimes(1);
  expect(openExternal).toHaveBeenCalledWith('https://example.com/a');
  expect(openExternal).toHaveBeenCalledTimes(1);
  expect(windowOpen).not.toHaveBeenCalled();
  act(() => root.unmount());
});
