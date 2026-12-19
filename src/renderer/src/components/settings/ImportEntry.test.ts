// @vitest-environment jsdom
/** The import entry under an app row (show-import-progress D8): steps, the reach ruler, Small facts. */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ImportEntry } from './ImportEntry';
import type { ImportEntryView } from '../../lib/settingsBrands';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement, root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const render = (view: ImportEntryView) =>
  act(() => root.render(React.createElement(ImportEntry, { view, testId: 'entry' })));

const VIEW: ImportEntryView = {
  steps: [
    { label: 'Signed in', state: 'done' },
    { label: 'Reading messages', state: 'now', detail: '3 of 5 calendars' },
    { label: 'Preparing search', state: 'next' },
  ],
  reach: { from: 0, to: 100, filled: { from: 25, to: 100 }, label: 'back to Jun 7, 2026' },
  facts: ['Latest batch 4 s ago', 'Google is slowing Brief down; it keeps trying'],
};

// Value: protects=the entry shows the steps in order with their Status Marks, a labelled ruler only when there is one, and its facts (show-import-progress D8); fails_when=steps lose order or marks, the ruler shows without reach, or reduced motion still animates; why_new=new component; seam=none
describe('ImportEntry', () => {
  it('renders steps in order with their marks', () => {
    render({ ...VIEW, steps: [...VIEW.steps, { label: 'Listing calendars', state: 'failed' }] });
    const items = [...container.querySelectorAll('[data-testid="entry"] ol > li')];
    expect(items.map((li) => li.textContent)).toEqual([
      'Signed in',
      'Reading messages3 of 5 calendars',
      'Preparing search',
      'Listing calendars',
    ]);
    expect(items.map((li) => li.querySelector('[data-status]')?.getAttribute('data-status'))).toEqual([
      'on',
      'busy',
      'off',
      'err',
    ]);
    expect(container.querySelector('.settings-import__facts')?.textContent).toBe(
      'Latest batch 4 s ago · Google is slowing Brief down; it keeps trying',
    );
  });

  it('keeps facts and details available when no phase is active', () => {
    const view: ImportEntryView = { ...VIEW, steps: [{ label: 'Reading', state: 'done' }] };
    act(() => root.render(React.createElement(ImportEntry, { view, phaseDetails: 'Search ready' })));
    expect(container.textContent).toContain('Search ready');
    expect(container.textContent).toContain('Latest batch 4 s ago');
  });

  it('renders no ruler when reach is null', () => {
    render({ ...VIEW, reach: null });
    expect(container.querySelector('.settings-reach')).toBeNull();
  });

  it('labels the ruler for assistive tech', () => {
    render(VIEW);
    const ruler = container.querySelector('.settings-reach')!;
    expect(ruler.getAttribute('role')).toBe('img');
    expect(ruler.getAttribute('aria-label')).toBe('back to Jun 7, 2026');
    const fill = ruler.querySelector<HTMLElement>('.settings-reach__fill')!;
    expect(fill.style.left).toBe('25%');
    expect(fill.style.width).toBe('75%');
  });

  it('sets no animation under reduced motion', () => {
    const css = readFileSync(join(__dirname, '../../styles/settings.css'), 'utf8');
    const block = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(block).toMatch(/\.settings-reach__fill[^{]*\{[^}]*transition:\s*none/);
    expect(css).toMatch(/\.settings-reach__fill\s*\{[^}]*transition:\s*width 600ms ease-out/);
  });
});
