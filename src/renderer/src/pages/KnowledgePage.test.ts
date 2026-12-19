// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  KnowledgeFileDetail,
  KnowledgeFileKey,
  KnowledgeListRequest,
  KnowledgeRow,
} from '../../../shared/web/knowledge';
import { setBriefForTests } from '../lib/brief';
import { NavigationHistoryProvider } from '../lib/navigationHistoryContext';
import { KnowledgePage } from './KnowledgePage';

vi.mock('../components/content-detail/MediaGallery', () => ({
  default: ({ manifest }: { manifest: { attachments: Array<{ filename: string; url: string | null }> } }) =>
    React.createElement('img', { alt: manifest.attachments[0]?.filename, src: manifest.attachments[0]?.url ?? '' }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const rows: KnowledgeRow[] = [
  {
    key: { kind: 'note', recordId: 'note-1' },
    title: 'Planning brief',
    source: 'apple-notes',
    accountId: 'notes',
    accountLabel: 'iCloud',
    timestamp: 10,
    from: null,
    detail: 'Projects',
    fileType: 'note',
    availability: 'local',
    starred: false,
    sizeBytes: null,
  },
  {
    key: { kind: 'attachment', recordId: 'mail-1', attachmentId: 'file-1' },
    title: 'Roadmap.pdf',
    heading: 'Review the platform changes',
    source: 'gmail',
    accountId: 'mail',
    accountLabel: 'Work',
    timestamp: 9,
    from: 'Anna',
    detail: null,
    fileType: 'document',
    availability: 'online',
    starred: false,
    sizeBytes: 1024,
  },
];
let visibleRows = rows;
let staleCursor = false;
let sourceStatus: string | null = null;
const sourceListeners = new Set<(change: { accountId: string; sequence: number; removal?: true }) => void>();
const listKnowledge = vi.fn(async (request: KnowledgeListRequest) => {
  if (staleCursor && request.cursor) throw Error('invalid-knowledge-scope');
  const visible = visibleRows.filter(
    (row) =>
      (request.view === 'all' ||
        (request.view === 'notes'
          ? row.key.kind === 'note'
          : request.view === 'attachments'
            ? row.key.kind === 'attachment'
            : row.key.kind !== 'note')) &&
      (!request.source || row.source === request.source) &&
      (!request.starred || row.starred) &&
      (!request.q || row.title.toLowerCase().includes(request.q.toLowerCase())),
  );
  return {
    rows: visible,
    total: staleCursor ? 52 : visible.length,
    nextCursor: staleCursor ? 'old-cursor' : null,
    generation: 'one',
  };
});
const activate = vi.fn(async () => undefined);
const inspectFile = vi.fn(async (): Promise<KnowledgeFileDetail> => ({
  row: rows[1]!,
  mime: 'application/pdf',
  state: 'ready',
  reason: null,
  progress: null,
  actions: ['open-pdf', 'reveal', 'save'],
  origin: { subject: 'Roadmap review', sender: 'Anna', accountLabel: 'Work', timestamp: 9 },
  pdf: true,
  version: 'v1',
}));
const inspectPage = vi.fn(async () => ({ evidence: null, state: 'pending', pageCount: 1, chunks: [] }));
const resolveFileMatch = vi.fn(async (): Promise<KnowledgeFileKey | null> => rows[1]!.key as KnowledgeFileKey);
const openPreview = vi.fn(async (_key, _bounds, _position, leaseId: string) => leaseId);
const closePreview = vi.fn(async () => null);
const updatePreview = vi.fn(async () => undefined);
const knowledgeImage = vi.fn(async () => ({
  grantId: 'added-image-grant',
  url: 'brief-media://content/added-image-grant/photo',
}));
const releaseContentMedia = vi.fn(async () => undefined);
const contentMedia = vi.fn(async () => ({
  recordId: 'mail-1',
  accountId: 'mail',
  source: 'gmail' as const,
  revision: 1,
  grantId: 'verified-grant',
  attachments: [
    {
      id: 'other',
      filename: 'other.png',
      kind: 'image' as const,
      mimeType: 'image/png',
      state: 'downloaded',
      url: 'brief-media://content/verified-grant/other',
    },
    {
      id: 'file-1',
      filename: 'photo.png',
      kind: 'image' as const,
      mimeType: 'image/png',
      state: 'downloaded',
      url: 'brief-media://content/verified-grant/file-1',
    },
  ],
}));
let container: HTMLDivElement;
let root: Root;

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}
async function mount(route = '/knowledge'): Promise<void> {
  await act(async () => {
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [route] },
        React.createElement(
          NavigationHistoryProvider,
          null,
          React.createElement(
            Routes,
            null,
            React.createElement(Route, { path: '/knowledge', element: React.createElement(KnowledgePage) }),
          ),
        ),
      ),
    );
  });
  await flush();
}

beforeEach(() => {
  localStorage.clear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  listKnowledge.mockClear();
  activate.mockClear();
  inspectFile.mockClear();
  inspectPage.mockClear();
  resolveFileMatch.mockClear();
  openPreview.mockClear();
  closePreview.mockClear();
  updatePreview.mockClear();
  knowledgeImage.mockClear();
  releaseContentMedia.mockClear();
  contentMedia.mockClear();
  visibleRows = rows;
  staleCursor = false;
  sourceStatus = null;
  sourceListeners.clear();
  setBriefForTests({
    listKnowledge,
    onSourceDataChanged: (listener: (change: { accountId: string; sequence: number; removal?: true }) => void) => {
      sourceListeners.add(listener);
      return () => {
        sourceListeners.delete(listener);
      };
    },
    knowledgeSources: async () => [
      {
        source: 'apple-notes',
        accountId: 'notes',
        label: 'Apple Notes',
        count: 1,
        status: sourceStatus,
        checkedAt: null,
      },
      { source: 'gmail', accountId: 'mail', label: 'Work', count: 1, status: null, checkedAt: null },
    ],
    setKnowledgeStar: async () => undefined,
    inspectKnowledge: async () => null,
    resolveKnowledgeAttachment: async () => null,
    knowledgeAttachmentDetail: async () => null,
    activateKnowledgeAttachment: activate,
    inspectKnowledgeFile: inspectFile,
    inspectFilePage: inspectPage,
    resolveFileMatch,
    knowledgeImage,
    contentMedia,
    releaseContentMedia,
    openKnowledgeFilePreview: openPreview,
    updateKnowledgeFilePreview: updatePreview,
    closeKnowledgeFilePreview: closePreview,
    onKnowledgeFilePreviewChanged: () => () => undefined,
    knowledgeFileAction: async () => undefined,
    knowledgeAddFiles: async () => [],
  });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setBriefForTests(null);
});

describe('KnowledgePage', () => {
  it('resolves an indexed file link to its current owned item and page', async () => {
    await mount('/knowledge?file=opaque-file&revision=r1&page=2');
    expect(resolveFileMatch).toHaveBeenCalledWith('opaque-file', 'r1', 2);
    expect(inspectPage).toHaveBeenCalledWith(rows[1]!.key, 2);
  });
  it('does not substitute a missing file revision', async () => {
    resolveFileMatch.mockResolvedValueOnce(null);
    await mount('/knowledge?file=opaque-file&revision=removed&page=2');
    expect(container.textContent).toContain('This file revision is no longer available here.');
    expect(inspectFile).not.toHaveBeenCalled();
  });
  it('resolves a saved source before listing and coalesces updates without tearing down the file', async () => {
    await mount('/knowledge?source=gmail&account=mail');
    expect(listKnowledge).toHaveBeenCalledTimes(1);
    expect(listKnowledge.mock.calls[0]![0]).toMatchObject({ source: 'gmail', accountId: 'mail' });
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="knowledge-row-1"]')!.click());
    const host = container.querySelector('[data-testid="knowledge-pdf-host"]');
    expect(host).toBeTruthy();
    const calls = listKnowledge.mock.calls.length;
    listKnowledge.mockRejectedValueOnce(Error('temporary'));
    for (let sequence = 1; sequence <= 5; sequence++) {
      await act(async () => {
        for (const listener of sourceListeners) listener({ accountId: 'mail', sequence });
      });
    }
    expect(listKnowledge).toHaveBeenCalledTimes(calls);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(listKnowledge).toHaveBeenCalledTimes(calls + 1);
    expect(container.textContent).toContain('Retry');
    expect(container.querySelector('[data-testid="knowledge-pdf-host"]')).toBe(host);
  });

  it('expands message files without transfers and shows verified repeat counts', async () => {
    const parent = { ...rows[1]!, messageGroup: { key: 'mail-group', count: 2, heading: 'Budget', thumbnailIds: [] } };
    const fixture = { total: 2, generation: 'one', nextCursor: null };
    listKnowledge.mockResolvedValueOnce({ ...fixture, rows: [parent] }).mockResolvedValueOnce({
      ...fixture,
      rows: [
        { ...rows[1]!, otherMessages: 1 },
        { ...rows[1]!, title: 'Other.pdf', key: { kind: 'attachment', recordId: 'mail-1', attachmentId: 'file-2' } },
      ],
    });
    await mount();
    const group = container.querySelector<HTMLButtonElement>('.knowledge-message-toggle');
    expect(group?.getAttribute('aria-expanded')).toBe('false');
    await act(async () => group!.click());
    expect(listKnowledge.mock.lastCall?.[0].groupKey).toBe('mail-group');
    expect(container.textContent).toContain('Other.pdf');
    expect(container.textContent).toContain('Also in 1 other message');
    await act(async () => group!.click());
    expect(container.textContent).not.toContain('Other.pdf');
    expect(activate).not.toHaveBeenCalled();
  });

  it('keeps context and file independent in every layout without acquiring a file', async () => {
    await mount();
    const click = async (name: string) =>
      act(async () => container.querySelector<HTMLButtonElement>('[aria-label="' + name + '"]')!.click());
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="knowledge-row-2"]')!.click());
    expect(container.querySelector('[aria-label="Source message"]')).toBeTruthy();
    for (const layout of ['Table', 'Gallery', 'Conversations', 'Inbox']) {
      await click(layout + ' view');
      const file = container.querySelector('[data-testid="knowledge-file-preview"]');
      if (layout === 'Table' || layout === 'Gallery') expect(container.textContent).toContain('Open preview');
      else expect(file).toBeTruthy();
      await click('Hide message');
      expect(container.querySelector('[aria-label="Source message"]')).toBeNull();
      await click('Show message');
      expect(container.querySelector('[data-testid="knowledge-file-preview"]')).toBe(file);
      expect(container.querySelector('[aria-label="Source message"]')).toBeTruthy();
    }
    expect(activate).not.toHaveBeenCalled();
  });
  it('retains the selected file across a refresh while on page two and ignores a late reply after removal', async () => {
    const fixture = { rows: [rows[1]!], total: 51, nextCursor: null, generation: 'two' };
    listKnowledge.mockResolvedValueOnce({ ...fixture, nextCursor: 'p2' }).mockResolvedValueOnce(fixture);
    await mount();
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Next page"]')!.click());
    await flush();
    expect(listKnowledge.mock.lastCall?.[0].cursor).toBe('p2');
    let finish!: (v: typeof fixture) => void;
    listKnowledge.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Refresh Knowledge"]')!.click());
    expect(listKnowledge.mock.lastCall?.[0].cursor).toBe('p2');
    expect(container.textContent).toContain('Roadmap.pdf');
    visibleRows = [rows[0]!];
    await act(async () => {
      for (const listener of sourceListeners) listener({ accountId: 'mail', sequence: 4, removal: true });
    });
    await act(async () => finish(fixture));
    expect(container.textContent).not.toContain('Roadmap.pdf');
  });
  it('uses a group-scoped first request without an empty cursor and remembers collapse', async () => {
    const grouped = {
      groups: [
        { key: 'thread-id', label: 'Planning', count: 1, accountId: 'mail', accountLabel: 'Work', source: 'gmail' },
      ],
      rows: [],
      total: 1,
      generation: 'test',
      nextCursor: null,
    };
    listKnowledge
      .mockResolvedValueOnce(grouped)
      .mockResolvedValueOnce({ total: 1, generation: 'test', nextCursor: null, rows: [rows[1]!] });
    localStorage.setItem('brief.knowledge.layout', 'conversations');
    await mount();
    expect(listKnowledge.mock.lastCall?.[0].groupKey).toBe('thread-id');
    expect(listKnowledge.mock.lastCall?.[0]).not.toHaveProperty('cursor');
    expect(container.textContent).toContain('Roadmap.pdf');
    expect(container.textContent).toContain('1 conversation');
    await act(async () => container.querySelector<HTMLButtonElement>('.knowledge-group-title')!.click());
    expect(container.textContent).not.toContain('Roadmap.pdf');
  });
  it('drops an account filter that is no longer in the visible sources', async () => {
    await mount('/knowledge?source=apple-notes&account=removed');
    expect(listKnowledge).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'apple-notes' }));
    expect(listKnowledge.mock.lastCall?.[0]).not.toHaveProperty('accountId');
  });

  it('shows the mixed library and scopes view, source and search reads', async () => {
    await mount();
    expect(container.textContent).toContain('Planning brief');
    expect(container.textContent).toContain('Roadmap.pdf');
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[data-testid="knowledge-view"]')!
        .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })),
    );
    await act(async () =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
        .find((x) => x.textContent?.trim() === 'Notes')!
        .click(),
    );
    await flush();
    expect(listKnowledge).toHaveBeenLastCalledWith(expect.objectContaining({ view: 'notes' }));
    expect(container.textContent).not.toContain('Roadmap.pdf');
    await act(async () => {
      const input = container.querySelector<HTMLInputElement>('[aria-label="Find in Knowledge"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Plan');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await flush();
    expect(listKnowledge).toHaveBeenLastCalledWith(expect.objectContaining({ view: 'notes', q: 'Plan' }));
  });

  it('opens notes and attachment previews without starting a transfer', async () => {
    await mount();
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="knowledge-row-1"]')!.click());
    await flush();
    expect(activate).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="knowledge-detail"]')).not.toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="inbox-close-reader"]')!.click());
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="knowledge-row-2"]')!.click());
    await flush();
    expect(container.querySelector('[data-testid="knowledge-row-2"] strong')?.textContent).toBe(
      'Review the platform changes',
    );
    expect(
      container.querySelector('.knowledge-row--selected [tabindex="0"][aria-label="Gmail · Work"]'),
    ).not.toBeNull();
    expect(activate).not.toHaveBeenCalled();
    expect(
      container.querySelector('[data-testid="knowledge-file-origin"] [aria-label="Open source message"]'),
    ).not.toBeNull();
  });

  it('opens a file preview and returns from its exact source without activating it again', async () => {
    await mount();
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="knowledge-row-2"]')!.click());
    await flush();
    expect(container.querySelector('[data-testid="knowledge-file-preview"]')).not.toBeNull();
    expect(container.textContent).toContain('Roadmap review');
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Open source message"]')).not.toBeNull();
    expect(activate).not.toHaveBeenCalled();
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Open source message"]')!.click());
    await flush();
    expect(container.querySelector('[data-testid="inbox-conversation-reader"]')).toBeNull();
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Back to file"]')).not.toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Back to file"]')!.click());
    await flush();
    expect(container.querySelector('[data-testid="knowledge-file-preview"]')).not.toBeNull();
    expect(activate).not.toHaveBeenCalled();
  });

  it('shows only the selected PNG through its source media grant', async () => {
    visibleRows = [{ ...rows[1]!, title: 'photo.png', fileType: 'image', availability: 'local' }];
    inspectFile.mockResolvedValueOnce({
      row: visibleRows[0]!,
      mime: 'image/png',
      state: 'downloaded',
      reason: 'An embedded preview is unavailable for this file type.',
      progress: null,
      actions: ['reveal', 'save'],
      origin: { subject: 'Photo', sender: 'Anna', accountLabel: 'Work', timestamp: 9 },
      pdf: false,
      version: 'v1',
    });
    await mount();
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="knowledge-row-1"]')!.click());
    await vi.waitFor(() => expect(contentMedia).toHaveBeenCalled());
    await flush();
    await vi.waitFor(() => expect(container.querySelector('img[alt="photo.png"]')).not.toBeNull());
    expect(container.querySelector('img[alt="other.png"]')).toBeNull();
    expect(container.textContent).not.toContain('An embedded preview is unavailable for this file type.');
  });

  it('releases an added PNG grant when its file pane closes', async () => {
    visibleRows = [
      {
        ...rows[1]!,
        key: { kind: 'added', id: '0e83184f-f1e8-480d-974f-708c4c656b2a' },
        title: 'photo.png',
        source: 'added',
        accountId: null,
        accountLabel: null,
        fileType: 'image',
        availability: 'local',
      },
    ];
    inspectFile.mockResolvedValueOnce({
      row: visibleRows[0]!,
      mime: 'image/png',
      state: 'ready',
      reason: 'An embedded preview is unavailable for this file type.',
      progress: null,
      actions: ['reveal', 'save', 'remove'],
      origin: null,
      pdf: false,
      version: 'v1',
    });
    await mount();
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="knowledge-row-1"]')!.click());
    await vi.waitFor(() => expect(container.querySelector('img[alt="photo.png"]')).not.toBeNull());
    expect(knowledgeImage).toHaveBeenCalledWith(visibleRows[0]!.key);
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Close reader"]')!.click());
    expect(releaseContentMedia).toHaveBeenCalledWith('added-image-grant');
  });

  it('refreshes a pending file detail until its PDF copy is ready', async () => {
    inspectFile.mockResolvedValueOnce({
      row: rows[1]!,
      mime: 'application/pdf',
      state: 'downloading',
      reason: null,
      progress: { completed: 256, total: 1024 },
      actions: ['cancel'],
      origin: { subject: 'Roadmap review', sender: 'Anna', accountLabel: 'Work', timestamp: 9 },
      pdf: false,
      version: 'v1',
    });
    await mount();
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="knowledge-row-2"]')!.click());
    await flush();
    expect(container.textContent).toContain('25%');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_600));
    });
    await flush();
    expect(container.querySelector('[data-testid="knowledge-pdf-host"]')).not.toBeNull();
    expect(inspectFile).toHaveBeenCalledTimes(2);
  });

  it('hides the native PDF surface while a global dialog is open', async () => {
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.dataset.testid === 'knowledge-pdf-host' ? new DOMRect(20, 40, 500, 400) : new DOMRect();
    });
    try {
      await mount();
      await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="knowledge-row-2"]')!.click());
      await vi.waitFor(() => expect(openPreview).toHaveBeenCalledTimes(1));
      const leaseId = openPreview.mock.calls[0]![3];
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      await act(async () => {
        document.body.append(dialog);
      });
      await vi.waitFor(() => expect(updatePreview).toHaveBeenCalledWith(leaseId, null));
      await act(async () => {
        dialog.remove();
      });
      await vi.waitFor(() =>
        expect(updatePreview).toHaveBeenCalledWith(leaseId, { x: 20, y: 40, width: 500, height: 400 }),
      );
    } finally {
      rect.mockRestore();
    }
  });

  it('closes an open reader when source revalidation removes its exact item', async () => {
    await mount();
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="knowledge-row-1"]')!.click());
    await flush();
    expect(container.querySelector('[data-testid="knowledge-detail"]')).not.toBeNull();
    visibleRows = [rows[1]!];
    expect(sourceListeners.size).toBeGreaterThan(0);
    await act(async () => {
      for (const listener of sourceListeners) listener({ accountId: 'notes', sequence: 2, removal: true });
    });
    await flush();
    expect(listKnowledge.mock.calls.length).toBeGreaterThan(1);
    await vi.waitFor(() => expect(container.querySelector('[data-testid="knowledge-detail"]')).toBeNull());
    expect(container.textContent).toContain('no longer available');
  });

  it('rebuilds the current cursor chain when a background revision invalidates page two', async () => {
    const first = { rows: [rows[0]!], total: 51, nextCursor: 'old', generation: 'one' };
    const second = { rows: [rows[1]!], total: 51, nextCursor: null, generation: 'one' };
    listKnowledge
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second)
      .mockRejectedValueOnce(Error('invalid-knowledge-scope'))
      .mockResolvedValueOnce({ ...first, nextCursor: 'new' })
      .mockResolvedValueOnce(second);
    await mount();
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Next page"]')!.click());
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Refresh Knowledge"]')!.click());
    await flush();
    expect(listKnowledge.mock.lastCall?.[0].cursor).toBe('new');
    expect(container.textContent).toContain('Roadmap.pdf');
  });
  it('returns to page 1 when a saved cursor is invalidated', async () => {
    staleCursor = true;
    await mount();
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Next page"]')!.click());
    await flush();
    expect(listKnowledge.mock.calls.some(([request]) => request.cursor === 'old-cursor')).toBe(true);
    expect(listKnowledge).toHaveBeenLastCalledWith(expect.not.objectContaining({ cursor: expect.anything() }));
    expect(container.textContent).not.toContain('Could not load Knowledge');
  });

  it('shows source recovery status and its Settings destination', async () => {
    sourceStatus = 'Disconnected';
    await mount();
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[data-testid="knowledge-sources"]')!
        .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })),
    );
    expect(document.querySelector('[role="menu"]')?.textContent).toContain('Disconnected');
    expect(document.querySelector('[role="menu"]')?.textContent).not.toContain('Apple Notes · Apple Notes');
    expect(document.querySelector<HTMLAnchorElement>('[role="menu"] a[href="/settings"]')).not.toBeNull();
  });
});
