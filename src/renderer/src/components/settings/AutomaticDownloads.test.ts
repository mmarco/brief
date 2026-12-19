// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { AutomaticDownloads } from './AutomaticDownloads';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('AutomaticDownloads', () => {
  it('shows seven source choices and saves one source', async () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    const save = vi.fn(async () => ({ slack: 50 as const }));
    await act(async () => root.render(React.createElement(AutomaticDownloads, { overrides: {}, onSave: save })));
    expect(host.querySelectorAll('select')).toHaveLength(7);
    const slack = host.querySelector<HTMLSelectElement>('select[aria-label="Slack automatic downloads"]')!;
    await act(async () => {
      slack.value = '50';
      slack.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(save).toHaveBeenCalledWith({ slack: 50 });
    await act(async () => root.unmount());
  });

  it('restores the committed choice and offers retry after a failed save', async () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    const save = vi.fn(async () => {
      throw new Error('disk-full');
    });
    await act(async () =>
      root.render(React.createElement(AutomaticDownloads, { overrides: { slack: 10 }, onSave: save })),
    );
    const slack = host.querySelector<HTMLSelectElement>('select[aria-label="Slack automatic downloads"]')!;
    await act(async () => {
      slack.value = '50';
      slack.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(slack.value).toBe('10');
    expect(host.textContent).toContain('Retry');
    await act(async () => root.unmount());
  });

  it('retries a failed reset with the empty override map', async () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    const save = vi.fn().mockRejectedValueOnce(new Error('disk-full')).mockResolvedValue({});
    await act(async () =>
      root.render(React.createElement(AutomaticDownloads, { overrides: { slack: 50 }, onSave: save })),
    );
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button:last-child')!.click();
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
    });
    expect(save).toHaveBeenNthCalledWith(2, {});
    await act(async () => root.unmount());
  });
});
