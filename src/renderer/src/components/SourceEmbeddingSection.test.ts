// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SourceEmbeddingSection } from './SourceEmbeddingSection';
import type { EmbeddingSnapshot } from '../../../shared/web/embeddingModels';
import type { RagStatus } from '../../../shared/web/ragSearch';
import { setBriefForTests } from '../lib/brief.js';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined, element: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  element?.remove();
  root = undefined;
  vi.useRealTimers();
});
const initial: EmbeddingSnapshot = {
  selected: 'nomic-embed-text-v1.5',
  active: null,
  pending: null,
  enabled: false,
  sequence: 0,
  phase: 'off',
  progress: null,
  error: null,
};
const status = (chunks: number, embedded: number, semantic: RagStatus['semantic'] = 'ready'): RagStatus => ({
  accounts: [{ accountId: 'a', source: 'gmail', documents: 3, chunks, embedded }],
  indexing: embedded < chunks,
  semantic,
});
function brief(snapshot: EmbeddingSnapshot, over: Record<string, unknown> = {}) {
  return {
    getSourceEmbeddings: vi.fn(async () => snapshot),
    onSourceEmbeddingsChanged: vi.fn(() => () => {}),
    sourceSearchStatus: vi.fn(async () => status(0, 0, 'disabled')),
    selectSourceEmbedding: vi.fn(async () => snapshot),
    useInstalledSourceEmbedding: vi.fn(async () => snapshot),
    downloadSourceEmbedding: vi.fn(async () => snapshot),
    cancelSourceEmbedding: vi.fn(async () => snapshot),
    disableSourceEmbedding: vi.fn(async () => snapshot),
    ...over,
  };
}
async function render() {
  element = document.createElement('div');
  document.body.append(element);
  root = createRoot(element);
  await act(async () => {
    root!.render(React.createElement(SourceEmbeddingSection));
  });
}
it('offers only Nomic, says it is optional and local, and downloads nothing on open', async () => {
  const b = brief(initial);
  setBriefForTests(b);
  await render();
  expect(element.textContent).not.toContain('Download and use');
  act(() => element.querySelector('button')!.click());
  expect(element.textContent).toContain('nomic-embed-text:v1.5');
  expect(element.textContent).toContain('about 275 MB');
  expect(element.textContent).toContain('On this device');
  expect(element.textContent).toContain('Manage models');
  expect(element.textContent).not.toContain('Qwen');
  expect(element.querySelector('select')).toBeNull();
  expect(b.downloadSourceEmbedding).not.toHaveBeenCalled();
});
it('says a retired Qwen selection is no longer supported and offers Download and use', async () => {
  const b = brief({ ...initial, error: 'qwen-retired' });
  setBriefForTests(b);
  await render();
  expect(element.textContent).toContain('Qwen3-Embedding 8B is no longer supported');
  const download = Array.from(element.querySelectorAll('button')).find(
    (button) => button.textContent === 'Download and use',
  )!;
  await act(async () => {
    download.click();
  });
  expect(b.downloadSourceEmbedding).toHaveBeenCalledOnce();
});
it('shows embedding progress as embedded out of indexed chunks', async () => {
  const on: EmbeddingSnapshot = {
    ...initial,
    active: 'nomic-embed-text-v1.5',
    enabled: true,
    phase: 'indexing',
    sequence: 1,
  };
  setBriefForTests(brief(on, { sourceSearchStatus: vi.fn(async () => status(40, 10)) }));
  await render();
  expect(element.querySelector('[data-testid="semantic-progress"]')?.textContent).toBe(
    '10 of 40 indexed chunks embedded',
  );
});
it('ignores an older action reply after a newer progress event', async () => {
  let emit!: (value: EmbeddingSnapshot) => void;
  let finish!: (value: EmbeddingSnapshot) => void;
  const pending = new Promise<EmbeddingSnapshot>((resolve) => {
    finish = resolve;
  });
  setBriefForTests(
    brief(initial, {
      onSourceEmbeddingsChanged: vi.fn((callback: (value: EmbeddingSnapshot) => void) => {
        emit = callback;
        return () => {};
      }),
      useInstalledSourceEmbedding: vi.fn(() => pending),
    }),
  );
  await render();
  await act(async () => {
    element.querySelector('button')!.click();
  });
  await act(async () => {
    Array.from(element.querySelectorAll('button'))
      .find((b) => b.textContent === 'Use downloaded model')!
      .click();
  });
  await act(async () => {
    emit({ ...initial, sequence: 2, phase: 'indexing', active: 'nomic-embed-text-v1.5', enabled: true });
  });
  await act(async () => {
    finish({ ...initial, sequence: 1, phase: 'verifying' });
  });
  expect(element.textContent).toContain('Nomic Embed Text v1.5 · indexing.');
});
it('shows an unavailable local runtime and explicit retry actions', async () => {
  const unavailable: EmbeddingSnapshot = {
    ...initial,
    sequence: 1,
    phase: 'unavailable',
    error: 'local-model-unavailable',
  };
  const b = brief(unavailable);
  setBriefForTests(b);
  await render();
  expect(element.textContent).toContain("The search model's runtime couldn't start.");
  expect(element.textContent).not.toContain('Start or install Ollama');
  const buttons = Array.from(element.querySelectorAll('button'));
  await act(async () => {
    buttons.find((button) => button.textContent === 'Retry using downloaded model')?.click();
  });
  await act(async () => {
    buttons.find((button) => button.textContent === 'Retry download and use')?.click();
  });
  expect(b.useInstalledSourceEmbedding).toHaveBeenCalledOnce();
  expect(b.downloadSourceEmbedding).toHaveBeenCalledOnce();
});
it("explains a runtime that couldn't start, with Retry, while keyword search keeps working", async () => {
  for (const error of ['runtime-start-failed', 'active-model-unavailable', 'model-download-unavailable']) {
    setBriefForTests(brief({ ...initial, sequence: 1, phase: 'unavailable', error }));
    await render();
    expect(element.textContent).toContain(
      "The search model's runtime couldn't start. Retry, and keyword search keeps working meanwhile.",
    );
    expect(Array.from(element.querySelectorAll('button')).map((button) => button.textContent)).toContain(
      'Retry download and use',
    );
  }
});
it('shows cancellation while downloading without reporting the model as enabled', async () => {
  const downloading: EmbeddingSnapshot = {
    ...initial,
    pending: 'nomic-embed-text-v1.5',
    sequence: 1,
    phase: 'downloading',
    progress: { status: 'pulling manifest', completed: 1, total: 4 },
  };
  const b = brief(downloading, { cancelSourceEmbedding: vi.fn(async () => ({ ...initial, sequence: 2 })) });
  setBriefForTests(b);
  await render();
  expect(element.textContent).toContain('pulling manifest · 25%');
  expect(element.textContent).toContain('off · downloading');
  const buttons = Array.from(element.querySelectorAll('button'));
  expect(buttons.find((button) => button.textContent === 'Use downloaded model')?.disabled).toBe(true);
  await act(async () => {
    buttons.find((button) => button.textContent === 'Cancel')?.click();
  });
  expect(b.cancelSourceEmbedding).toHaveBeenCalledOnce();
});

it('serializes progress reads, marks stale progress and recovers; unmount cancels polling', async () => {
  vi.useFakeTimers();
  let resolve!: (value: unknown) => void;
  const read = vi
    .fn()
    .mockReturnValueOnce(
      new Promise((r) => {
        resolve = r;
      }),
    )
    .mockRejectedValueOnce(Error('timeout'))
    .mockResolvedValue({ semantic: 'ready', accounts: [{ chunks: 1, embedded: 1 }] });
  setBriefForTests({
    sourceSearchStatus: read,
    getSourceEmbeddings: async () => ({ sequence: 1, enabled: true, phase: 'ready' }),
    onSourceEmbeddingsChanged: () => () => {},
  });
  const host = document.createElement('div'),
    root = createRoot(host);
  try {
    await act(async () => root.render(React.createElement(SourceEmbeddingSection)));
    await act(async () => vi.advanceTimersByTime(10_000));
    expect(read).toHaveBeenCalledOnce();
    await act(async () => resolve({ semantic: 'ready', accounts: [{ chunks: 1, embedded: 1 }] }));
    expect(host.textContent).toContain('1 of 1');
    await act(async () => vi.advanceTimersByTime(2000));
    expect(host.textContent).toContain('counts are stale');
    expect(host.textContent).not.toContain('v1.5 · ready');
    await act(async () => vi.advanceTimersByTime(2000));
    expect(host.textContent).not.toContain('counts are stale');
  } finally {
    act(() => root.unmount());
  }
  await act(async () => vi.advanceTimersByTime(10_000));
  expect(read).toHaveBeenCalledTimes(3);
});
