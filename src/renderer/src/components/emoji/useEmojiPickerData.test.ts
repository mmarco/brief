// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setBriefForTests } from '../../lib/brief.js';
import { useRecentEmoji, useSlackEmojiCatalog } from './useEmojiPickerData.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ACCOUNT_A = '00000000-0000-4000-8000-00000000000a';
const ACCOUNT_B = '00000000-0000-4000-8000-00000000000b';
let host: HTMLDivElement;
let root: Root;
const api = {
  getRecentEmoji: vi.fn(),
  addRecentEmoji: vi.fn(),
  slackEmojiCatalog: vi.fn(),
};
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  for (const fn of Object.values(api)) fn.mockReset();
  setBriefForTests({ ...api, backgroundReads: {} });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setBriefForTests(null);
});

it('reads the recent list and records a choice first, a custom one with its account', async () => {
  api.getRecentEmoji.mockResolvedValue([{ char: '👍' }]);
  api.addRecentEmoji.mockImplementation((entry) => Promise.resolve([entry, { char: '👍' }]));
  let hook: ReturnType<typeof useRecentEmoji> | null = null;
  function Probe(): null {
    hook = useRecentEmoji();
    return null;
  }
  await act(async () => root.render(React.createElement(Probe)));
  expect(hook!.recent).toEqual([{ char: '👍' }]);
  await act(async () => hook!.record({ custom: 'shipit' }));
  expect(api.addRecentEmoji).not.toHaveBeenCalled();
  await act(async () => hook!.record({ custom: 'shipit' }, ACCOUNT_A));
  expect(api.addRecentEmoji).toHaveBeenCalledWith({ custom: 'shipit', accountId: ACCOUNT_A });
  expect(hook!.recent).toEqual([{ custom: 'shipit', accountId: ACCOUNT_A }, { char: '👍' }]);
});

it('reads the recent list only once it is enabled', async () => {
  api.getRecentEmoji.mockResolvedValue([{ char: '👍' }]);
  let hook: ReturnType<typeof useRecentEmoji> | null = null;
  function Probe({ enabled }: { enabled: boolean }): null {
    hook = useRecentEmoji(enabled);
    return null;
  }
  await act(async () => root.render(React.createElement(Probe, { enabled: false })));
  expect(api.getRecentEmoji).not.toHaveBeenCalled();
  expect(hook!.recent).toEqual([]);
  await act(async () => root.render(React.createElement(Probe, { enabled: true })));
  expect(api.getRecentEmoji).toHaveBeenCalledTimes(1);
  expect(hook!.recent).toEqual([{ char: '👍' }]);
});

it('reads the catalog of the account asked for and never shows another account', async () => {
  api.slackEmojiCatalog.mockImplementation(({ accountId }) =>
    accountId === ACCOUNT_A
      ? Promise.resolve([{ name: 'shipit', image: null, animated: false, aliasChar: null }])
      : new Promise(() => {}),
  );
  let items: unknown;
  function Probe({ accountId }: { accountId?: string }): null {
    items = useSlackEmojiCatalog(accountId);
    return null;
  }
  await act(async () => root.render(React.createElement(Probe, {})));
  expect(items).toBeUndefined();
  expect(api.slackEmojiCatalog).not.toHaveBeenCalled();
  await act(async () => root.render(React.createElement(Probe, { accountId: ACCOUNT_A })));
  expect(items).toEqual([{ name: 'shipit', image: null, animated: false, aliasChar: null }]);
  await act(async () => root.render(React.createElement(Probe, { accountId: ACCOUNT_B })));
  expect(api.slackEmojiCatalog).toHaveBeenLastCalledWith({ accountId: ACCOUNT_B });
  expect(items).toBeUndefined();
});
