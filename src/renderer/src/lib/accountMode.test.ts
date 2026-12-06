// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { AccountModeView } from '../../../shared/web/accountMode';
import {
  chooseAccountGroupKind,
  chooseAccountKind,
  chooseAccountMode,
  resetAccountModeForTests,
  useAccountModeView,
} from './accountMode';

const view = (mode: AccountModeView['mode']): AccountModeView => ({
  mode,
  kinds: [{ accountId: 'a', kind: 'work', chosen: false }],
});

describe('account mode in the window', () => {
  const bridge = {
    accountMode: vi.fn(async () => view('all')),
    backgroundReads: { accountMode: vi.fn(async () => view('all')) },
    setAccountMode: vi.fn(async (mode: AccountModeView['mode']) => view(mode)),
    setAccountKind: vi.fn(async () => view('all')),
    setAccountGroupKind: vi.fn(async () => view('work')),
    onInboxLocalChanged: vi.fn(),
  };
  beforeEach(() => {
    resetAccountModeForTests();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    (window as unknown as { brief: unknown }).brief = bridge;
  });
  afterEach(() => {
    vi.clearAllMocks();
    delete (window as unknown as { brief?: unknown }).brief;
  });

  it('saves a new mode through main, and not the mode it already has', async () => {
    await chooseAccountMode('all');
    expect(bridge.setAccountMode).not.toHaveBeenCalled();
    await chooseAccountMode('work');
    expect(bridge.setAccountMode).toHaveBeenCalledWith('work');
  });

  it('saves an account kind through main; null returns the default', async () => {
    await chooseAccountKind('a', 'both');
    await chooseAccountKind('a', null);
    expect(bridge.setAccountKind.mock.calls).toEqual([
      ['a', 'both'],
      ['a', null],
    ]);
  });

  it('leaves filtered-mode cache for the main invalidation after a grouped save', async () => {
    const previous = view('work');
    const next: AccountModeView = { mode: 'work', kinds: [{ accountId: 'a', kind: 'personal', chosen: true }] };
    bridge.backgroundReads.accountMode.mockResolvedValue(previous);
    bridge.setAccountGroupKind.mockResolvedValue(next);
    const host = document.createElement('div');
    const root = createRoot(host);
    const Display = () => createElement('span', null, JSON.stringify(useAccountModeView()));
    await act(async () => {
      root.render(createElement(Display));
    });
    expect(host.textContent).toBe(JSON.stringify(previous));
    await act(async () => {
      await chooseAccountGroupKind('google', 'key:a', 'personal');
    });
    expect(host.textContent).toBe(JSON.stringify(previous));
    await act(async () => {
      root.unmount();
    });
  });
});
