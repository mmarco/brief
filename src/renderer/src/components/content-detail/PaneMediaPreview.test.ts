// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi, afterEach } from 'vitest';
import { PreviewActions, PaneMediaPreview, usePanePreview } from './PaneMediaPreview';
const inspect = vi.hoisted(() =>
  vi.fn(() => ({
    detail: { id: 'r', source: 'gmail', accountId: 'a', attachments: [{ id: 'f', state: 'downloaded' }] },
    attachmentAction: vi.fn(),
  })),
);
vi.mock('../../lib/useInspectedContent', () => ({ useInspectedContent: inspect }));
vi.mock('./PaneGallery', () => ({ PaneGallery: () => React.createElement('div', null, 'Photo') }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const item = { accountId: 'a', recordId: 'r', displayId: 'r', fileId: 'f' };
function Trigger() {
  const pane = usePanePreview();
  return React.createElement(
    'button',
    {
      id: 'tile',
      onClick: (e: React.MouseEvent<HTMLButtonElement>) =>
        pane?.open({ items: [item], selectedRecordId: 'r', selectedFileId: 'f' }, e.currentTarget),
    },
    'Open',
  );
}
function mount() {
  const node = document.createElement('div');
  document.body.append(node);
  const root = createRoot(node);
  const render = (key = 'reader', trigger = true) =>
    act(() =>
      root.render(
        React.createElement(
          React.Fragment,
          null,
          React.createElement('button', { id: 'list' }),
          React.createElement(
            'section',
            {
              onKeyDown: (event: React.KeyboardEvent) => {
                if (event.key === 'Escape') node.dataset.closed = 'true';
              },
            },
            React.createElement(PaneMediaPreview, {
              readerKey: key,
              children: React.createElement(
                'div',
                { id: 'covered' },
                React.createElement('h2', { tabIndex: -1 }, 'Heading'),
                trigger && React.createElement(Trigger),
                trigger &&
                  React.createElement(PreviewActions, {
                    recordId: 'r',
                    children: React.createElement('button', { id: 'file' }, 'File'),
                  }),

                React.createElement('input', { defaultValue: 'draft' }),
              ),
            }),
          ),
        ),
      ),
    );
  render();
  const get = (s: string) => node.querySelector<HTMLElement>(s)!;
  const click = (sel: string) => act(() => get(sel).click());
  click('#tile');
  const key = (key: string) =>
    act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
  return {
    render,
    get,
    click,
    key,
    done: () => {
      act(() => root.unmount());
      node.remove();
    },
  };
}
afterEach(() => {
  vi.useRealTimers();
});
it('keeps the reader mounted and restores focus without affecting the list', () => {
  const { get, click, render, done } = mount();
  try {
    const input = get('input') as HTMLInputElement;
    input.value = 'my draft';
    expect(get('#covered').inert).toBe(true);
    expect(get('#list').inert).toBeFalsy();
    expect(document.activeElement).toBe(get('[aria-label="Close preview"]'));
    render();
    click('[aria-label="Close preview"]');
    expect(document.activeElement).toBe(get('#tile'));
    expect(input).toBe(get('input'));
    expect(input.value).toBe('my draft');
    click('#tile');
    render('reader', false);
    click('[aria-label="Close preview"]');
    expect(document.activeElement).toBe(get('h2'));
    render();
    click('#tile');
    render('other');
    expect(get('[aria-label="Close preview"]')).toBeNull();
    expect(get('#covered').inert).toBeFalsy();
  } finally {
    done();
  }
});
it('Full screen hides controls inside the pane until pointer or keyboard input', () => {
  vi.useFakeTimers();
  const { click, get, key, done } = mount();
  try {
    const pane = get('[data-testid="pane-media-preview"]');
    const move = () =>
      act(() => {
        pane.dispatchEvent(new Event('pointermove', { bubbles: true }));
      });
    click('[aria-label="Full screen"]');
    expect(pane.dataset.quiet).toBe('true');
    expect(document.activeElement).toBe(pane);
    move();
    act(() => {
      vi.advanceTimersByTime(2499);
    });
    expect(pane.dataset.quiet).toBeUndefined();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(pane.dataset.quiet).toBe('true');
    key('Tab');
    expect(pane.dataset.quiet).toBeUndefined();
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(pane.dataset.quiet).toBeUndefined();
    move();
    key('Escape');
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(pane.dataset.quiet).toBeUndefined();
    expect(get('[aria-label="Full screen"]')).toBeTruthy();
    key('Escape');
    expect(document.activeElement).toBe(get('#tile'));
  } finally {
    done();
  }
});

it('anchors to the visible part of a scrolled reader', () => {
  const { click, get, done } = mount();
  try {
    click('[aria-label="Close preview"]');
    const parent = get('#covered').parentElement!;
    parent.style.overflow = 'auto';
    parent.scrollTop = 165;
    click('#tile');
    expect(parent.style.overflow).toBe('hidden');
    expect(get('.pane-media-preview').style.top).toBe('165px');
    click('[aria-label="Close preview"]');
    expect(parent.style.overflow).toBe('auto');
    expect(parent.scrollTop).toBe(165);
  } finally {
    done();
  }
});

it('restores the preview when Escape comes from a file action in the toolbar', () => {
  const { get, click, key, done } = mount();
  try {
    click('[aria-label="Full screen"]');
    key('Tab');
    const outer = get('#file').closest('section')!.parentElement!.parentElement!;
    get('#file').focus();
    key('Escape');
    expect(outer.dataset.closed).toBeUndefined();
    expect(get('[aria-label="Full screen"]')).toBeTruthy();
    key('Escape');
    expect(document.activeElement).toBe(get('#tile'));
  } finally {
    done();
  }
});

it('keeps current file actions when a virtual row is recycled and hands them back when it returns', async () => {
  const { get, render, done } = mount();
  try {
    inspect.mockClear();
    expect(get('#file')).toBeTruthy();
    expect(inspect).not.toHaveBeenCalled();
    await act(async () => {
      render('reader', false);
    });
    expect(get('[aria-label="File actions"]')).toBeTruthy();
    expect(inspect).toHaveBeenCalledWith('r');
    render();
    expect(get('[aria-label="File actions"]')).toBeNull();
    expect(get('#file')).toBeTruthy();
  } finally {
    done();
  }
});

it('does not offer actions from a different account or file after the row disappears', () => {
  const { get, render, done } = mount();
  try {
    const current = inspect();
    for (const detail of [
      { ...current.detail, accountId: 'other' },
      { ...current.detail, id: 'other' },
      { ...current.detail, attachments: [{ id: 'other', state: 'downloaded' }] },
      { ...current.detail, attachments: [{ id: 'f', state: 'unavailable' }] },
    ]) {
      inspect.mockReturnValue({ ...current, detail });
      render('reader', false);
      expect(get('[aria-label="File actions"]')).toBeNull();
      expect(get('[aria-label="Close preview"]')).toBeTruthy();
      render();
    }
  } finally {
    inspect.mockReset();
    done();
  }
});
