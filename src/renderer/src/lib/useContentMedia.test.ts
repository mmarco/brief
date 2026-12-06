// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { useContentMedia } from './useContentMedia';
import type { ContentMediaManifest } from '../../../shared/web/contentMedia';
import { setBriefForTests } from './brief.js';
import { RetainedRecordScope } from './retainedRecordScope';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined, host: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
});
const result = (id: string, grantId = id): ContentMediaManifest => ({
  recordId: id,
  accountId: 'A',
  source: 'gmail',
  revision: 1,
  grantId,
  attachments: [],
});
function Harness({ id, version = 'ready' }: { id: string; version?: string }) {
  const media = useContentMedia(id, 'A', version);
  return React.createElement('output', null, media.manifest?.recordId ?? (media.error ? 'error' : 'pending'));
}
async function render(id: string, version = 'ready') {
  if (!root) {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  }
  await act(async () => {
    root!.render(React.createElement(Harness, { id, version }));
  });
}
it('drops and releases a late selection, then releases its replacement on unmount', async () => {
  let resolve!: (m: ContentMediaManifest) => void;
  const late = new Promise<ContentMediaManifest>((done) => {
    resolve = done;
  });
  const release = vi.fn(async () => undefined),
    download = vi.fn();
  setBriefForTests({
    contentMedia: vi.fn((id: string) => (id === 'old' ? late : Promise.resolve(result(id)))),
    releaseContentMedia: release,
    attachmentAction: download,
  });
  await render('old');
  await render('new');
  expect(host.textContent).toBe('new');
  await act(async () => resolve(result('old')));
  expect(host.textContent).toBe('new');
  expect(release).toHaveBeenCalledWith('old');
  act(() => root!.unmount());
  root = undefined;
  expect(release).toHaveBeenCalledWith('new');
  expect(download).not.toHaveBeenCalled();
});
it('does not reread identical polling metadata or enqueue downloads, and refreshes a completed copy', async () => {
  let count = 0;
  const read = vi.fn(async (id: string) => result(id, String(++count))),
    release = vi.fn(async () => undefined),
    download = vi.fn();
  setBriefForTests({ contentMedia: read, releaseContentMedia: release, attachmentAction: download });
  await render('same', 'pending');
  await render('same', 'pending');
  expect(read).toHaveBeenCalledTimes(1);
  await render('same', 'downloaded');
  expect(read).toHaveBeenCalledTimes(2);
  expect(release).toHaveBeenCalledWith('1');
  expect(download).not.toHaveBeenCalled();
  expect(read).toHaveBeenNthCalledWith(1, 'same', undefined, expect.stringMatching(/^[0-9a-f]{64}$/), undefined);
  expect(read).toHaveBeenNthCalledWith(2, 'same', '1', expect.stringMatching(/^[0-9a-f]{64}$/), undefined);
});
it('coalesces same-record refreshes and cancels pending preparation before its reply on selection change', async () => {
  let changed: () => void = () => {};
  let reply!: (value: ContentMediaManifest) => void;
  const delayed = new Promise<ContentMediaManifest>((resolve) => {
    reply = resolve;
  });
  const read = vi.fn().mockReturnValueOnce(delayed).mockResolvedValue(result('new'));
  const release = vi.fn(async () => undefined);
  setBriefForTests({
    contentMedia: read,
    releaseContentMedia: release,
    onConnectorStatusChanged: (callback: () => void) => {
      changed = callback;
      return () => {
        changed = () => {};
      };
    },
  });
  await render('old');
  const requestId = read.mock.calls[0]![2];
  await act(async () => {
    changed();
    changed();
    changed();
  });
  expect(read).toHaveBeenCalledTimes(1);
  await render('new');
  expect(release).toHaveBeenCalledWith(requestId);
  expect(host.textContent).toBe('new');
  await act(async () => reply(result('old')));
  expect(host.textContent).toBe('new');
  expect(release).toHaveBeenCalledWith('old');
  expect(read).toHaveBeenCalledTimes(2);
});
it('runs one fresh read after coalesced hints without overlapping preparation', async () => {
  let changed: () => void = () => {};
  let reply!: (value: ContentMediaManifest) => void;
  const delayed = new Promise<ContentMediaManifest>((resolve) => {
    reply = resolve;
  });
  const read = vi.fn().mockReturnValueOnce(delayed).mockResolvedValue(result('same', 'updated'));
  setBriefForTests({
    contentMedia: read,
    releaseContentMedia: vi.fn(async () => undefined),
    onConnectorStatusChanged: (callback: () => void) => {
      changed = callback;
      return () => {};
    },
  });
  await render('same');
  await act(async () => {
    changed();
    changed();
  });
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => reply(result('same', 'first')));
  expect(read).toHaveBeenCalledTimes(2);
  expect(host.textContent).toBe('same');
  expect(read.mock.calls[1]![1]).toBe('first');
});
it('keeps preparation failure separate and never retains failed resources', async () => {
  setBriefForTests({
    contentMedia: vi.fn(async () => {
      throw new Error('failed');
    }),
    releaseContentMedia: vi.fn(async () => undefined),
  });
  await render('failed');
  expect(host.textContent).toBe('error');
});

it('drops an active manifest after a connector-status deletion hint without acquiring a file', async () => {
  let changed: () => void = () => {};
  const read = vi.fn().mockResolvedValueOnce(result('removed')).mockResolvedValueOnce(null);
  const release = vi.fn(async () => undefined),
    download = vi.fn();
  setBriefForTests({
    contentMedia: read,
    releaseContentMedia: release,
    attachmentAction: download,
    onConnectorStatusChanged: (callback: () => void) => {
      changed = callback;
      return () => {
        changed = () => {};
      };
    },
  });
  await render('removed');
  expect(host.textContent).toBe('removed');
  await act(async () => changed());
  expect(host.textContent).toBe('pending');
  expect(release).toHaveBeenCalledWith('removed');
  expect(download).not.toHaveBeenCalled();
});
it('prepares only the selected representation, cancels its lease and fences late replies', async () => {
  const { useMediaPreparation } = await import('./useContentMedia');
  const prepare = vi.fn();
  let reply!: (value: unknown) => void;
  prepare
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          reply = resolve;
        }),
    )
    .mockResolvedValue({
      id: 'next',
      filename: 'next.tiff',
      kind: 'image',
      mimeType: 'image/png',
      state: 'copied',
      url: 'brief-media://current',
      preview: 'ready',
    });
  const release = vi.fn(async () => {});
  setBriefForTests({ prepareContentMedia: prepare, releaseContentMedia: release });
  const native = {
    id: 'native',
    filename: 'native.png',
    kind: 'image' as const,
    mimeType: 'image/png',
    state: 'copied',
    url: 'brief-media://native',
    preview: 'ready' as const,
  };
  function Preview({ id }: { id: string }) {
    const result = useMediaPreparation(
      'a'.repeat(64),
      id === 'native' ? native : { ...native, id, filename: id + '.tiff', url: null, preview: 'unprepared' },
      0,
      false,
    );
    return React.createElement('output', null, result.descriptor?.url ?? 'preparing');
  }
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(Preview, { id: 'native' })));
  expect(prepare).not.toHaveBeenCalled();
  await act(async () => root!.render(React.createElement(Preview, { id: 'old' })));
  const oldToken = prepare.mock.calls[0]![0].requestId;
  await act(async () => root!.render(React.createElement(Preview, { id: 'next' })));
  expect(release).toHaveBeenCalledWith(oldToken);
  expect(host.textContent).toBe('brief-media://current');
  await act(async () => reply({ ...native, url: 'brief-media://stale' }));
  expect(host.textContent).toBe('brief-media://current');
  act(() => root!.unmount());
  root = undefined;
  expect(release).toHaveBeenCalledWith(prepare.mock.calls[1]![0].requestId);
});
it('renders a preparation rejection as a display failure and releases the failed lease on cleanup', async () => {
  const { useMediaPreparation } = await import('./useContentMedia');
  const release = vi.fn(async () => {}),
    prepare = vi.fn(async (_request: { requestId: string }) => {
      throw Error('worker unavailable');
    });
  setBriefForTests({ prepareContentMedia: prepare, releaseContentMedia: release });
  const file = {
    id: 'f',
    filename: 'photo.heic',
    kind: 'image' as const,
    mimeType: 'image/heic',
    state: 'downloaded',
    url: null,
    preview: 'unprepared' as const,
  };
  function Preview() {
    const result = useMediaPreparation('g', file, 0, false);
    return React.createElement('output', null, result.descriptor?.preview + ':' + result.descriptor?.message);
  }
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(Preview)));
  expect(host.textContent).toBe('failed:Local preview unavailable. Use Reveal in Finder below.');
  expect(prepare).toHaveBeenCalledTimes(1);
  act(() => root!.unmount());
  root = undefined;
  expect(release).toHaveBeenCalledWith(prepare.mock.calls[0]![0].requestId);
});
it('does not render a released converted URL when returning from a native selection while fresh preparation is pending', async () => {
  const { useMediaPreparation } = await import('./useContentMedia');
  const converted = {
    id: 'converted',
    filename: 'photo.heic',
    kind: 'image' as const,
    mimeType: 'image/heic',
    state: 'downloaded',
    url: null,
    preview: 'unprepared' as const,
  };
  const native = {
    ...converted,
    id: 'native',
    filename: 'photo.png',
    mimeType: 'image/png',
    url: 'brief-media://native',
    preview: 'ready' as const,
  };
  const firstUrl = 'brief-media://released-first-preview';
  const first = { ...converted, mimeType: 'image/png', url: firstUrl, preview: 'ready' as const };
  let reply!: (value: typeof first) => void;
  const prepare = vi
    .fn()
    .mockResolvedValueOnce(first)
    .mockImplementationOnce(
      () =>
        new Promise<typeof first>((resolve) => {
          reply = resolve;
        }),
    );
  const release = vi.fn(async () => {});
  setBriefForTests({ prepareContentMedia: prepare, releaseContentMedia: release });
  function Preview({ id }: { id: string }) {
    const result = useMediaPreparation('a'.repeat(64), id === 'native' ? native : converted, 0, false);
    return result.descriptor?.url
      ? React.createElement('img', { src: result.descriptor.url })
      : React.createElement('output', null, 'preparing');
  }
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  try {
    await act(async () => root!.render(React.createElement(Preview, { id: 'converted' })));
    expect(host.querySelector('img')?.getAttribute('src')).toBe(firstUrl);
    const firstToken = prepare.mock.calls[0]![0].requestId;
    await act(async () => root!.render(React.createElement(Preview, { id: 'native' })));
    expect(release).toHaveBeenCalledWith(firstToken);
    expect(host.querySelector('img')?.getAttribute('src')).toBe(native.url);
    await act(async () => root!.render(React.createElement(Preview, { id: 'converted' })));
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(host.querySelector('img')?.getAttribute('src')).not.toBe(firstUrl);
    expect(host.textContent).toBe('preparing');
    await act(async () => reply({ ...first, url: 'brief-media://fresh-preview' }));
    expect(host.querySelector('img')?.getAttribute('src')).toBe('brief-media://fresh-preview');
  } finally {
    if (reply) await act(async () => reply({ ...first, url: 'brief-media://fresh-preview' }));
  }
});

it('declares the retained-record detail only inside its scope (the Content page); every other reader asks for current media', async () => {
  const read = vi.fn(async (id: string) => result(id));
  setBriefForTests({
    contentMedia: read,
    releaseContentMedia: vi.fn(async () => undefined),
    attachmentAction: vi.fn(),
  });
  await render('thread');
  expect(read).toHaveBeenLastCalledWith('thread', undefined, expect.any(String), undefined);
  act(() => root!.unmount());
  root = createRoot(host);
  await act(async () => {
    root!.render(
      React.createElement(
        RetainedRecordScope.Provider,
        { value: true },
        React.createElement(Harness, { id: 'detail' }),
      ),
    );
  });
  expect(read).toHaveBeenLastCalledWith('detail', undefined, expect.any(String), 'retained-detail');
});
