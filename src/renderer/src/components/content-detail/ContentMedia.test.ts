// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { ContentMediaManifest } from '../../../../shared/web/contentMedia';
const state = vi.hoisted(() => ({ manifest: null as ContentMediaManifest | null, loading: false, error: false }));
const hook = vi.hoisted(() => vi.fn(() => state));
vi.mock('../../lib/useContentMedia', () => ({ useContentMedia: hook }));
vi.mock('./MediaGallery', () => ({ default: () => React.createElement('div', { 'data-testid': 'library' }) }));
import { PaneMediaPreview } from './PaneMediaPreview';
import { ContentMedia, MediaErrorBoundary, TimelineMedia } from './ContentMedia';
import { setBriefForTests } from '../../lib/brief.js';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it('scopes the larger strip to WhatsApp in both timeline and compact media', async () => {
  const node = document.createElement('div');
  const root = createRoot(node);
  const file = {
    id: 'photo',
    filename: 'photo.png',
    mimeType: 'image/png',
    state: 'downloaded' as const,
    kind: 'image' as const,
    url: 'brief-media://photo',
    preview: 'ready' as const,
  };
  state.manifest = {
    recordId: 'r',
    accountId: 'a',
    source: 'whatsapp',
    revision: 1,
    grantId: 'grant',
    attachments: [file],
  };
  try {
    await act(async () =>
      root.render(
        React.createElement(TimelineMedia, {
          files: [file],
          recordId: 'r',
          accountId: 'a',
          fileState: 's',
          whatsapp: true,
        }),
      ),
    );
    expect(node.querySelector('.message-media-strip--whatsapp')).not.toBeNull();
    await act(async () =>
      root.render(
        React.createElement(ContentMedia, {
          recordId: 'r',
          accountId: 'a',
          fileState: 's',
          compact: true,
          whatsapp: true,
        }),
      ),
    );
    expect(node.querySelector('.message-media-strip--whatsapp')).not.toBeNull();
    await act(async () =>
      root.render(React.createElement(ContentMedia, { recordId: 'r', accountId: 'a', fileState: 's', compact: true })),
    );
    expect(node.querySelector('.message-media-strip--whatsapp')).toBeNull();
  } finally {
    act(() => root.unmount());
  }
});
it('opens the selected compact preview and never substitutes a sibling after refresh', async () => {
  const node = document.createElement('div');
  const root = createRoot(node);
  const makeFile = (id: string) => ({
    id,
    filename: id + '.png',
    mimeType: 'image/png',
    state: 'downloaded' as const,
    kind: 'image' as const,
    url: 'brief-media://' + id,
    preview: 'ready' as const,
  });
  const files = [makeFile('first'), makeFile('second')];
  state.manifest = {
    recordId: 'r',
    accountId: 'a',
    source: 'gmail',
    revision: 1,
    grantId: 'grant',
    attachments: files,
  };
  const render = () =>
    act(async () =>
      root.render(
        React.createElement(TimelineMedia, {
          files,
          recordId: 'r',
          accountId: 'a',
          fileState: 'downloaded',
        }),
      ),
    );
  try {
    await render();
    expect(hook).not.toHaveBeenCalled();
    await act(async () => node.querySelector<HTMLButtonElement>('[aria-label="Preview second.png"]')!.click());
    expect(node.querySelector('[data-testid=library]')).not.toBeNull();
    state.manifest = { ...state.manifest, attachments: [files[0]!] };
    await render();
    expect(node.querySelector('[data-testid=library]')).toBeNull();
    expect(node.textContent).toContain('Close preview');
  } finally {
    act(() => root.unmount());
  }
});
afterEach(() => {
  state.manifest = null;
  state.loading = false;
  state.error = false;
  vi.clearAllMocks();
});
it.each([false, 'failure'])('keeps a failed PDF open recoverable with its Reveal guidance (%s)', async (failure) => {
  const node = document.createElement('div'),
    root = createRoot(node);
  const openPdf = vi.fn(async () => {
    if (failure === 'failure') throw Error('unavailable');
    return false;
  });
  setBriefForTests({ openContentPdf: openPdf });
  state.manifest = {
    recordId: 'r',
    accountId: 'a',
    source: 'gmail',
    revision: 1,
    grantId: 'g',
    attachments: [
      {
        id: 'f',
        filename: 'report.pdf',
        kind: 'pdf',
        mimeType: 'application/pdf',
        state: 'downloaded',
        url: null,
        preview: 'unprepared',
      },
    ],
  };
  try {
    await act(async () =>
      root.render(React.createElement(ContentMedia, { recordId: 'r', accountId: 'a', fileState: 's' })),
    );
    await act(async () => node.querySelector<HTMLButtonElement>('button')!.click());
    expect(openPdf).toHaveBeenCalledWith('g', 'f');
    expect(node.querySelector('[role=status]')?.textContent).toContain('Use Reveal below.');
    expect(node.querySelector<HTMLButtonElement>('button')!.textContent).toBe('View PDF: report.pdf');
    expect(node.querySelector('[data-testid=library]')).toBeNull();
  } finally {
    act(() => root.unmount());
  }
});
it('ignores a PDF open failure that settles after the reader changes record and account', async () => {
  const node = document.createElement('div'),
    root = createRoot(node);
  let settle!: (opened: boolean) => void;
  setBriefForTests({
    openContentPdf: () =>
      new Promise<boolean>((resolve) => {
        settle = resolve;
      }),
  });
  state.manifest = {
    recordId: 'first',
    accountId: 'account-a',
    source: 'gmail',
    revision: 1,
    grantId: 'first-grant',
    attachments: [
      {
        id: 'first-file',
        filename: 'first.pdf',
        kind: 'pdf',
        mimeType: 'application/pdf',
        state: 'downloaded',
        url: null,
        preview: 'unprepared',
      },
    ],
  };
  try {
    await act(async () =>
      root.render(
        React.createElement(ContentMedia, { recordId: 'first', accountId: 'account-a', fileState: 'downloaded' }),
      ),
    );
    await act(async () => node.querySelector<HTMLButtonElement>('button')!.click());
    state.manifest = {
      recordId: 'second',
      accountId: 'account-b',
      source: 'gmail',
      revision: 1,
      grantId: 'second-grant',
      attachments: [
        {
          id: 'second-file',
          filename: 'second.pdf',
          kind: 'pdf',
          mimeType: 'application/pdf',
          state: 'downloaded',
          url: null,
          preview: 'unprepared',
        },
      ],
    };
    await act(async () =>
      root.render(
        React.createElement(ContentMedia, { recordId: 'second', accountId: 'account-b', fileState: 'downloaded' }),
      ),
    );
    await act(async () => settle(false));
    expect(node.textContent).toContain('View PDF: second.pdf');
    expect(node.textContent).not.toContain('first.pdf: PDF preview unavailable');
  } finally {
    await act(async () => root.unmount());
    setBriefForTests(null);
  }
});
it('keeps pending, preparation error and unsupported original states honest without claiming acquisition failure', async () => {
  const node = document.createElement('div'),
    root = createRoot(node);
  const render = () =>
    act(async () => root.render(React.createElement(ContentMedia, { recordId: 'r', accountId: 'a', fileState: 's' })));
  try {
    state.loading = true;
    await render();
    expect(node.textContent).toContain('Preparing local media');
    state.loading = false;
    state.error = true;
    await render();
    expect(node.textContent).toContain('File details and Reveal remain');
    state.error = false;
    state.manifest = {
      recordId: 'r',
      accountId: 'a',
      source: 'gmail',
      revision: 1,
      grantId: 'g',
      attachments: [
        {
          id: 'f',
          filename: 'original.heic',
          kind: 'unsupported',
          mimeType: 'image/heic',
          state: 'downloaded',
          url: null,
        },
      ],
    };
    await render();
    expect(node.textContent).toContain('original.heic: this format cannot be displayed');
    expect(node.querySelector('[data-testid=library]')).toBeNull();
    state.manifest = {
      ...state.manifest,
      attachments: [
        { ...state.manifest.attachments[0]!, kind: 'image', mimeType: 'image/png', url: 'brief-media://local' },
      ],
    };
    await render();
    expect(node.querySelector('[data-testid=library]')).toBeTruthy();
    // native-email-rendering D12: an inline image the original email view shows in place is not shown again.
    await act(async () =>
      root.render(
        React.createElement(ContentMedia, {
          recordId: 'r',
          accountId: 'a',
          fileState: 's',
          hiddenAttachmentIds: ['f'],
        }),
      ),
    );
    expect(node.querySelector('[data-testid=library]')).toBeNull();
    await act(async () =>
      root.render(React.createElement(ContentMedia, { recordId: 'legacy', accountId: null, fileState: 's' })),
    );
    expect(node.textContent).toBe('');
  } finally {
    act(() => root.unmount());
  }
});
it('contains an unavailable library so the surrounding reader still renders', () => {
  const node = document.createElement('div'),
    root = createRoot(node),
    log = vi.spyOn(console, 'error').mockImplementation(() => {});
  function Broken(): never {
    throw Error('chunk unavailable');
  }
  try {
    act(() =>
      root.render(
        React.createElement(
          'div',
          null,
          'Readable body',
          React.createElement(MediaErrorBoundary, null, React.createElement(Broken)),
          'Reveal in Finder',
        ),
      ),
    );
    expect(node.textContent).toContain('Readable body');
    expect(node.textContent).toContain('Media viewer unavailable');
    expect(node.textContent).toContain('Reveal in Finder');
  } finally {
    act(() => root.unmount());
    log.mockRestore();
  }
});
it('shows Obsidian embeds from the vault: the gallery, Reveal for other files, and why a file is not shown', async () => {
  const node = document.createElement('div'),
    root = createRoot(node),
    reveal = vi.fn();
  try {
    state.manifest = {
      recordId: 'n',
      accountId: 'v',
      source: 'obsidian',
      revision: 1,
      grantId: 'g',
      attachments: [
        {
          id: 'a'.repeat(64),
          filename: 'photo.png',
          kind: 'image',
          mimeType: 'image/png',
          state: 'available',
          url: 'brief-media://content/x/y',
        },
        {
          id: 'b'.repeat(64),
          filename: 'report.pdf',
          kind: 'unsupported',
          mimeType: 'application/pdf',
          state: 'available',
          url: null,
        },
        {
          id: 'c'.repeat(64),
          filename: 'diagram.png',
          kind: 'image',
          mimeType: 'image/png',
          state: 'changed',
          url: null,
        },
      ],
    };
    await act(async () =>
      root.render(
        React.createElement(ContentMedia, { recordId: 'n', accountId: 'v', fileState: 's', onReveal: reveal }),
      ),
    );
    expect(node.querySelector('[data-testid=library]')).toBeTruthy();
    act(() => node.querySelector<HTMLButtonElement>('[data-testid="reveal-embed-report.pdf"]')!.click());
    expect(reveal).toHaveBeenCalledWith('b'.repeat(64));
    expect(node.querySelector('[data-testid="embed-state-diagram.png"]')?.textContent).toContain(
      'changed since the last check',
    );
    state.manifest = {
      ...state.manifest,
      attachments: state.manifest.attachments.map((a) => ({ ...a, state: 'disconnected', url: null })),
    };
    await act(async () =>
      root.render(
        React.createElement(ContentMedia, { recordId: 'n', accountId: 'v', fileState: 't', onReveal: reveal }),
      ),
    );
    expect(node.querySelector('[data-testid=library]')).toBeNull();
    expect(node.querySelectorAll('[data-testid^="embed-state-"]')).toHaveLength(3);
    expect(node.querySelector('[data-testid^="reveal-embed-"]')).toBeNull();
  } finally {
    act(() => root.unmount());
  }
});

it('offers neither a gallery nor PDF action without verified local preparation availability', async () => {
  const node = document.createElement('div'),
    root = createRoot(node);
  try {
    for (const stateValue of ['pending', 'failed', 'unavailable', 'downloaded']) {
      state.manifest = {
        recordId: 'r',
        accountId: 'a',
        source: 'gmail',
        revision: 1,
        grantId: 'g',
        attachments: [
          {
            id: 'image',
            filename: 'photo.heic',
            kind: 'image',
            mimeType: 'image/heic',
            state: stateValue,
            url: null,
            preview: 'failed',
          },
          {
            id: 'pdf',
            filename: 'report.pdf',
            kind: 'pdf',
            mimeType: 'application/pdf',
            state: stateValue,
            url: null,
            preview: 'failed',
          },
        ],
      };
      await act(async () =>
        root.render(React.createElement(ContentMedia, { recordId: 'r', accountId: 'a', fileState: stateValue })),
      );
      expect(node.querySelector('[data-testid=library]')).toBeNull();
      expect(node.querySelector('button')).toBeNull();
      if (stateValue === 'downloaded') expect(node.textContent).toContain('File details and Reveal remain below.');
    }
  } finally {
    act(() => root.unmount());
  }
});
it('opens compact and deferred photos in the pane while keeping the strip mounted', async () => {
  const el = document.createElement('section');
  document.body.append(el);
  const root = createRoot(el);
  const file = {
    id: 'f',
    filename: 'photo.png',
    mimeType: 'image/png',
    kind: 'image' as const,
    state: 'downloaded' as const,
    url: 'brief-media://f',
  };
  state.manifest = { accountId: 'a', recordId: 'r', source: 'gmail', revision: 1, grantId: 'g', attachments: [file] };
  const p = { accountId: 'a', recordId: 'r', fileState: 's', compact: true };
  try {
    for (const child of [
      React.createElement(ContentMedia, p),
      React.createElement(TimelineMedia, { ...p, files: [file] }),
    ]) {
      await act(async () => root.render(React.createElement(PaneMediaPreview, { readerKey: 'x', children: child })));
      const b = el.querySelector('button')!;
      await act(async () => b.click());
      expect(el.querySelector('[data-testid="pane-media-preview"]')).toBeTruthy();
      expect(el.contains(b)).toBe(true);
      await act(async () => el.querySelector<HTMLButtonElement>('[aria-label="Close preview"]')!.click());
    }
  } finally {
    act(() => root.unmount());
    el.remove();
  }
});
