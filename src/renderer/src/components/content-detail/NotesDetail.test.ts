// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppleNotesDetail } from '../../../../shared/web/sourceInspection';
import { AppleNotesDetailView } from './NotesDetail';
import { ReaderSourceLinkContext } from '../inbox/readerMailHeader';
import { setBriefForTests } from '../../lib/brief';
import { TOAST_EVENT } from '../../lib/openInSource';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let container: HTMLDivElement;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
});

const detail = (over: Partial<AppleNotesDetail> = {}): AppleNotesDetail => ({
  id: 'note-a',
  source: 'apple-notes',
  accountId: 'icloud',
  accountLabel: 'iCloud',
  title: 'Signature checklist',
  preview: '',
  timestamp: Date.UTC(2026, 9, 12),
  context: 'work',
  bodyMd: '## Before signing\n- [ ] Review notice\n\n| Person | Role |\n| --- | --- |\n| Anna | Legal |',
  bodyStatus: 'ok',
  bodyFormat: 'html',
  enabled: true,
  fields: [
    { label: 'Folder', value: 'Projects' },
    { label: 'Modified', value: 'October 12' },
  ],
  participants: ['Anna'],
  deepLinkUri: null,
  ...over,
});

function mount(value: AppleNotesDetail): void {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root?.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(AppleNotesDetailView, { detail: value, onOpenExternal: vi.fn() }),
      ),
    ),
  );
}

describe('AppleNotesDetailView document layout', () => {
  it('leads with the note and available facts, then renders its checklist and table', () => {
    mount(detail());
    expect(container.querySelector('h1')?.textContent).toBe('Signature checklist');
    expect(container.querySelector('[data-testid="notes-facts"]')?.textContent).toContain('Projects');
    expect(container.querySelector('[data-testid="notes-facts"]')?.textContent).toContain('October 12');
    expect(container.querySelector('[data-testid="notes-participants"]')?.textContent).toContain('Anna');
    expect(container.querySelector('table')?.textContent).toContain('Legal');
    expect(container.querySelector('input[type="checkbox"]')).not.toBeNull();
    expect(container.querySelector('details.content-inspector__metadata')?.hasAttribute('open')).toBe(false);
  });

  // Value: protects=a stored timestamp in Created or Modified reads as a date; fails_when=the raw stored value shows;
  // why_new=real notes store these facts as ISO timestamps and the reader printed them as stored.
  it('shows a stored timestamp fact as a date and leaves other values as stored', () => {
    const base = detail();
    mount({
      ...base,
      fields: [
        { label: 'Folder', value: 'Projects' },
        { label: 'Modified', value: '2026-12-04T21:19:44.215Z' },
        { label: 'Created', value: 'Not recorded' },
      ],
    });
    const facts = container.querySelector('[data-testid="notes-facts"]')!.textContent!;
    expect(facts).not.toContain('2026-12-04T21:19:44.215Z');
    expect(facts).toContain('2026');
    expect(facts).toContain('Dec');
    expect(facts).toContain('Not recorded');
  });

  it('omits unsupported actions and participants while retaining a partial-body warning', () => {
    mount(detail({ participants: [], deepLinkUri: null, bodyStatus: 'partial' }));
    expect(container.querySelector('[data-testid="notes-participants"]')).toBeNull();
    expect(container.textContent).not.toContain('Open in Apple Notes');
    expect(container.textContent?.toLowerCase()).toContain('incomplete');
  });
});

describe('AppleNotesDetailView body dialect', () => {
  it('shows each line of a text note on its own line', () => {
    mount(detail({ bodyFormat: 'text', bodyMd: 'Packing\nPassport\nCharger' }));
    expect(container.querySelectorAll('[data-testid="content-body-md"] br')).toHaveLength(2);
  });
});

// Value: protects=in the shared reader frame the note's "Open in" link shows on the frame's first line and not below
// the body, and a standalone detail keeps its button (unify-inbox-reader-headers D1; inbox-conversations "The reader
// header has one layout for every source"); fails_when=the link shows twice, in neither place, or opens another
// address; why_new=the link was a body button in every host.
describe('AppleNotesDetailView source link', () => {
  const mountIn = (slot: HTMLElement | null, onOpenExternal: (uri: string) => void): void => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    act(() =>
      root?.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(
            ReaderSourceLinkContext.Provider,
            { value: slot },
            React.createElement(AppleNotesDetailView, {
              detail: detail({ deepLinkUri: 'https://www.icloud.com/notes/' }),
              onOpenExternal,
            }),
          ),
        ),
      ),
    );
  };

  it('draws the link in the frame slot and no button in the body; a failed open shows the toast only', async () => {
    const slot = document.createElement('span');
    document.body.append(slot);
    const detailOpen = vi.fn();
    const openExternal = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('refused'));
    setBriefForTests({ openExternal });
    const toasts: string[] = [];
    const onToast = (event: Event): void => {
      toasts.push((event as CustomEvent<{ message: string }>).detail.message);
    };
    window.addEventListener(TOAST_EVENT, onToast);
    mountIn(slot, detailOpen);
    const link = slot.querySelector<HTMLButtonElement>('button.reader-source-link');
    expect(link?.textContent).toBe('Open in Apple Notes');
    expect(slot.querySelectorAll('button')).toHaveLength(1);
    expect(container.querySelector('.content-detail__open')).toBeNull();
    await act(async () => link!.click());
    expect(openExternal.mock.calls).toEqual([['https://www.icloud.com/notes/']]);
    expect(toasts).toEqual([]);
    // A refused link: the existing toast, and the detail's own failure path (which replaces the reader) stays unused.
    await act(async () => link!.click());
    expect(toasts).toEqual(['Could not open Apple Notes.']);
    expect(detailOpen).not.toHaveBeenCalled();
    window.removeEventListener(TOAST_EVENT, onToast);
    slot.remove();
  });

  it('keeps the body button outside a frame', () => {
    const open = vi.fn();
    mountIn(null, open);
    const button = container.querySelector<HTMLButtonElement>('.content-detail__open');
    expect(button?.textContent).toContain('Open in Apple Notes');
    act(() => button!.click());
    expect(open.mock.calls).toEqual([['https://www.icloud.com/notes/']]);
  });
});
