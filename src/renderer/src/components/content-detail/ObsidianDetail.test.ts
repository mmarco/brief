// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ObsidianDetail } from '../../../../shared/web/sourceInspection';
import { ObsidianDetailView } from './ObsidianDetail';
import { InspectedContentReader } from './InspectedContentReader';
import type { InspectedContentState } from '../../lib/useInspectedContent';
import { setBriefForTests } from '../../lib/brief.js';
import { ReaderSourceLinkContext } from '../inbox/readerMailHeader';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement, root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  setBriefForTests({ openExternal: vi.fn() });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const detail = (over: Partial<ObsidianDetail> = {}): ObsidianDetail => ({
  id: 'note-a',
  source: 'obsidian',
  accountId: 'v',
  accountLabel: 'Research',
  title: 'Plan',
  preview: '',
  timestamp: Date.UTC(2024, 2, 12),
  context: 'work',
  bodyMd: 'See [[Budget|the budget]] and [[Missing]] and ![[d.png]].',
  bodyStatus: 'ok',
  bodyFormat: 'markdown',
  enabled: true,
  fields: [],
  folder: 'Projects',
  noteDate: '2024-03-12',
  dateSource: 'property',
  createdAt: 1,
  modifiedAt: 2,
  tags: ['finance'],
  properties: [
    { name: 'status', type: 'text', value: 'draft' },
    { name: 'due', type: 'date', value: '2026-10-01' },
  ],
  propertiesState: 'ok',
  removed: null,
  links: [
    {
      target: 'Budget',
      subpath: null,
      display: 'the budget',
      embed: false,
      origin: 'body',
      resolution: 'resolved',
      note: { recordId: 'note-b', title: 'Budget' },
      file: null,
    },
    {
      target: 'Missing',
      subpath: null,
      display: null,
      embed: false,
      origin: 'body',
      resolution: 'unresolved',
      note: null,
      file: null,
    },
    {
      target: 'd.png',
      subpath: null,
      display: null,
      embed: true,
      origin: 'body',
      resolution: 'resolved',
      note: null,
      file: 'd.png',
    },
  ],
  bodyLinks: [{ index: 0, recordId: 'note-b', title: 'Budget' }],
  openInObsidian: { available: true, reason: null },
  ...over,
});
const text = (): string => container.textContent ?? '';

describe('ObsidianDetailView', () => {
  it('keeps properties and import facts closed while document warnings and grouped links stay visible', () => {
    const open = vi.fn();
    act(() =>
      root.render(
        React.createElement(ObsidianDetailView, {
          detail: detail({
            propertiesState: 'invalid',
            links: [
              ...detail().links,
              {
                target: 'Many',
                subpath: null,
                display: null,
                embed: false,
                origin: 'body',
                resolution: 'ambiguous',
                note: null,
                file: null,
              },
              {
                target: 'Secret',
                subpath: null,
                display: null,
                embed: false,
                origin: 'body',
                resolution: 'excluded',
                note: null,
                file: null,
              },
            ],
          }),
          onOpenRecord: open,
        }),
      ),
    );
    expect(container.querySelector('details[data-testid="obsidian-properties"]')?.hasAttribute('open')).toBe(false);
    expect(container.querySelector('details.content-inspector__metadata')?.hasAttribute('open')).toBe(false);
    expect(container.querySelector('[data-testid="obsidian-properties-invalid"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="obsidian-links-resolved"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="obsidian-links-unresolved"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="obsidian-links-ambiguous"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="obsidian-links-excluded"]')).toBeTruthy();
  });
  it('shows folder, note date and its source, context, tags, properties and grouped links', () => {
    act(() => root.render(React.createElement(ObsidianDetailView, { detail: detail(), onOpenRecord: vi.fn() })));
    for (const expected of [
      'Projects',
      '2024-03-12 (from a date property)',
      'Work',
      '#finance',
      'status',
      'draft (text)',
      '2026-10-01 (date)',
    ])
      expect(text()).toContain(expected);
    expect(container.querySelector('[data-testid="obsidian-links-resolved"]')?.textContent).toContain('the budget');
    expect(container.querySelector('[data-testid="obsidian-links-unresolved"]')?.textContent).toContain('Missing');
    expect(container.querySelector('img,video,a')).toBeNull();
  });
  it('labels invalid properties and a removed note, whose links then navigate nowhere', () => {
    act(() =>
      root.render(
        React.createElement(ObsidianDetailView, {
          detail: detail({ propertiesState: 'invalid', properties: [], removed: { at: 5, reason: 'excluded' } }),
          onOpenRecord: vi.fn(),
        }),
      ),
    );
    expect(container.querySelector('[data-testid="obsidian-properties-invalid"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="obsidian-removed"]')?.textContent).toContain('Excluded in Obsidian');
    expect(container.querySelector('.content-markdown button, [data-testid="obsidian-links"] button')).toBeNull();
  });
  it("opens a resolved link's note from the body and the link list, by pointer and keyboard focus", () => {
    const onOpenRecord = vi.fn();
    act(() => root.render(React.createElement(ObsidianDetailView, { detail: detail(), onOpenRecord })));
    const inBody = container.querySelector<HTMLButtonElement>('.content-markdown button.wikilink')!;
    expect(inBody.textContent).toBe('the budget');
    inBody.focus();
    expect(document.activeElement).toBe(inBody);
    act(() => inBody.click());
    const inList = container.querySelector<HTMLButtonElement>('[data-testid="obsidian-links-resolved"] button')!;
    act(() => inList.click());
    expect(onOpenRecord.mock.calls).toEqual([['note-b'], ['note-b']]);
  });
  it('keeps a focused code block and wikilink when a re-read returns an equal note', () => {
    // A background re-read returns new objects with the same content (useInspectedContent).
    const onOpenRecord = vi.fn();
    const body = 'See [[Budget|the budget]].\n\n```\n' + 'code'.repeat(50) + '\n```';
    const render = (): void =>
      act(() =>
        root.render(React.createElement(ObsidianDetailView, { detail: detail({ bodyMd: body }), onOpenRecord })),
      );
    render();
    const pre = container.querySelector<HTMLElement>('.content-markdown pre')!;
    const link = container.querySelector<HTMLButtonElement>('.content-markdown button.wikilink')!;
    pre.focus();
    expect(document.activeElement).toBe(pre);
    render();
    expect(container.querySelector('.content-markdown pre')).toBe(pre);
    expect(document.activeElement).toBe(pre);
    expect(container.querySelector('.content-markdown button.wikilink')).toBe(link);
  });
});

describe('Open in Obsidian', () => {
  it.each([
    ['not-installed', "Obsidian isn't installed on this Mac."],
    ['removed', 'This note is no longer in the vault.'],
    ['vault-unavailable', 'The vault is not available to Brief right now.'],
  ] as const)('is unavailable with its reason: %s', (reason, text) => {
    act(() =>
      root.render(
        React.createElement(ObsidianDetailView, {
          detail: detail({ openInObsidian: { available: false, reason } }),
          onOpenRecord: vi.fn(),
        }),
      ),
    );
    expect(container.querySelector<HTMLButtonElement>('[data-testid="open-in-obsidian"]')!.disabled).toBe(true);
    expect(container.querySelector('[data-testid="open-in-obsidian-reason"]')?.textContent).toBe(text);
  });
  it('asks main by record id alone, by keyboard focus and pointer, and shows a failure', async () => {
    const openInObsidian = vi
      .fn()
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, error: 'macOS could not open the note in Obsidian.' });
    setBriefForTests({ openInObsidian, openExternal: vi.fn() });
    act(() => root.render(React.createElement(ObsidianDetailView, { detail: detail(), onOpenRecord: vi.fn() })));
    const button = container.querySelector<HTMLButtonElement>('[data-testid="open-in-obsidian"]')!;
    button.focus();
    expect(document.activeElement).toBe(button);
    await act(async () => button.click());
    expect(openInObsidian).toHaveBeenCalledWith('note-a');
    expect(container.querySelector('[data-testid="open-in-obsidian-error"]')).toBeNull();
    await act(async () => button.click());
    expect(container.querySelector('[data-testid="open-in-obsidian-error"]')?.textContent).toBe(
      'macOS could not open the note in Obsidian.',
    );
  });
  it('leaves an obsidian:// link in a note body inert', () => {
    const openExternal = vi.fn();
    setBriefForTests({ openExternal });
    act(() =>
      root.render(
        React.createElement(ObsidianDetailView, {
          detail: detail({ bodyMd: '[open it](obsidian://open?vault=x&file=y)', bodyLinks: [], links: [] }),
          onOpenRecord: vi.fn(),
        }),
      ),
    );
    expect(container.querySelector('.content-markdown button')).toBeNull();
    expect(container.querySelector('.content-markdown')?.textContent).toContain('open it');
  });
});

describe('following a link in the live reader', () => {
  it("opens the linked note's record and Back returns to the first note", () => {
    const state = (id: string): InspectedContentState =>
      ({
        detail: detail({ id, title: id }),
        loading: false,
        error: null,
        attachmentAction: vi.fn(),
        openExternal: vi.fn(),
      }) as unknown as InspectedContentState;
    let back: () => void = () => undefined;
    function Page(): JSX.Element {
      const location = useLocation();
      const navigate = useNavigate();
      back = () => navigate(-1);
      return React.createElement(
        'div',
        { 'data-path': location.pathname },
        React.createElement(InspectedContentReader, {
          inspection: state(decodeURIComponent(location.pathname.split('/').pop()!)),
        }),
      );
    }
    act(() =>
      root.render(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/content/note-a'] },
          React.createElement(
            Routes,
            null,
            React.createElement(Route, { path: '/content/:id', element: React.createElement(Page) }),
          ),
        ),
      ),
    );
    act(() => container.querySelector<HTMLButtonElement>('.content-markdown button.wikilink')!.click());
    expect(container.querySelector('[data-path]')?.getAttribute('data-path')).toBe('/content/note-b');
    act(() => back());
    expect(container.querySelector('[data-path]')?.getAttribute('data-path')).toBe('/content/note-a');
  });
});

// Value: protects=in the shared frame an available "Open in Obsidian" is the frame's link, and an unavailable one
// stays in the body with its reason (unify-inbox-reader-headers D1); fails_when=the reason is lost or the link shows
// twice; why_new=Obsidian drew a private button below its facts.
describe('Open in Obsidian in the shared frame', () => {
  const mountIn = (slot: HTMLElement, value: ObsidianDetail): void =>
    act(() =>
      root.render(
        React.createElement(
          ReaderSourceLinkContext.Provider,
          { value: slot },
          React.createElement(ObsidianDetailView, { detail: value, onOpenRecord: vi.fn() }),
        ),
      ),
    );
  it('draws an available link in the slot and asks main by record id', async () => {
    const openInObsidian = vi.fn(async () => ({ ok: true as const }));
    setBriefForTests({ openExternal: vi.fn(), openInObsidian });
    const slot = document.createElement('span');
    document.body.append(slot);
    mountIn(slot, detail());
    const link = slot.querySelector<HTMLButtonElement>('button.reader-source-link')!;
    expect(link.textContent).toBe('Open in Obsidian');
    expect(container.querySelector('[data-testid="open-in-obsidian"]')).toBe(null);
    await act(async () => link.click());
    expect(openInObsidian).toHaveBeenCalledTimes(1);
    slot.remove();
  });
  it('keeps an unavailable control and its reason in the body', () => {
    const slot = document.createElement('span');
    document.body.append(slot);
    mountIn(slot, detail({ openInObsidian: { available: false, reason: 'removed' } }));
    expect(slot.querySelector('button')).toBeNull();
    expect(container.querySelector<HTMLButtonElement>('[data-testid="open-in-obsidian"]')!.disabled).toBe(true);
    expect(container.querySelector('[data-testid="open-in-obsidian-reason"]')?.textContent).toBe(
      'This note is no longer in the vault.',
    );
    slot.remove();
  });
});
