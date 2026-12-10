// @vitest-environment jsdom
/**
 * Slack's Settings parts (add-slack-source): the channel picker (ranked,
 * starred pre-checked, DMs included, suggestions unavailable), the account
 * actions and Free up space.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PICKER_POLL_MS, SlackPickerDialog, channelFacts, selectionChoices } from './SlackPickerDialog';
import { SlackFreeSpaceDialog } from './SlackFreeSpaceDialog';
import { freeSpaceQuestion, reclaimLine, sizeLabel, slackAccountActions } from './SlackAccountRows';
import type { SlackPicker, SlackPickerRow } from '../../../../shared/web/slack';
import { setBriefForTests } from '../../lib/brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement | undefined;
let root: Root | undefined;
afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.restoreAllMocks();
});
function render(node: React.ReactElement): void {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root!.render(node);
  });
}
const q = <T extends Element = HTMLElement>(id: string): T | null =>
  container!.querySelector<T>(`[data-testid="${id}"]`);
const flush = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

const row = (conversationId: string, over: Partial<SlackPickerRow> = {}): SlackPickerRow => ({
  conversationId,
  kind: 'channel',
  name: conversationId.toLowerCase(),
  starred: false,
  muted: false,
  archived: false,
  selected: false,
  suggested: false,
  sectionName: null,
  memberCount: null,
  fromMe: 0,
  mentions: 0,
  score: 0,
  ...over,
});

const ready: SlackPicker['catalog'] = { state: 'ready', readAt: 1, failedAt: null };

describe('SlackPickerDialog', () => {
  const picker = (
    suggestions: SlackPicker['suggestions']['state'],
    catalog: SlackPicker['catalog'] = ready,
  ): SlackPicker => ({
    catalog,
    suggestions: { state: suggestions, readAt: suggestions === 'ready' ? 1 : null },
    windowDays: 365,
    rows:
      catalog.state === 'ready'
        ? [
            row('C1', { name: 'eng', mentions: 4, fromMe: 12, score: 30 }),
            row('C2', { name: 'design', starred: true, suggested: true, score: 9, memberCount: 40 }),
            row('G3', { name: 'leads', kind: 'private', score: 1 }),
            row('D4', { kind: 'im', name: 'Ana', selected: true, suggested: true }),
            row('G5', { kind: 'mpim', name: 'ana, ben', selected: true, suggested: true }),
          ]
        : [],
  });

  it("lists channels in main's order with starred ones checked, notes DMs as included, and saves every choice", async () => {
    const setSlackSelection = vi.fn(async () => ({ id: 'slack', status: 'connected' }));
    setBriefForTests({ getSlackPicker: vi.fn(async () => picker('ready')), setSlackSelection });
    const onSaved = vi.fn(),
      onClose = vi.fn();
    render(React.createElement(SlackPickerDialog, { accountId: 'acc', workspace: 'Acme', onClose, onSaved }));
    expect(q('slack-picker-loading')).not.toBeNull();
    await flush();
    const names = [...container!.querySelectorAll('.slack-picker__name')].map((n) => n.textContent);
    expect(names).toEqual(['#eng', '#design', '#leads']);
    expect(q<HTMLInputElement>('slack-picker-C2')!.checked).toBe(true);
    expect(q<HTMLInputElement>('slack-picker-C1')!.checked).toBe(false);
    expect(q('slack-picker-dms')!.textContent).toMatch(/Every direct message \(1\) and group DM \(1\) is included/);
    expect(q('slack-picker-no-suggestions')).toBeNull();
    expect(container!.textContent).toContain('4 mentions of you · 12 of your messages');
    act(() => q<HTMLInputElement>('slack-picker-C1')!.click());
    act(() => q<HTMLInputElement>('slack-picker-C2')!.click());
    await act(async () => {
      q<HTMLButtonElement>('slack-picker-save')!.click();
    });
    await flush();
    expect(setSlackSelection).toHaveBeenCalledWith('acc', [
      { conversationId: 'C1', selected: true },
      { conversationId: 'C2', selected: false },
      { conversationId: 'G3', selected: false },
      { conversationId: 'D4', selected: true },
      { conversationId: 'G5', selected: true },
    ]);
    expect(onSaved).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('says when suggestions could not be read, still lists the catalog, and Check again searches again and follows main', async () => {
    vi.useFakeTimers();
    try {
      const getSlackPicker = vi.fn(async () => picker('unavailable'));
      const refreshSlackPicker = vi.fn(async () => picker('loading'));
      setBriefForTests({ getSlackPicker, refreshSlackPicker, setSlackSelection: vi.fn() });
      render(
        React.createElement(SlackPickerDialog, {
          accountId: 'acc',
          workspace: 'Acme',
          onClose: vi.fn(),
          onSaved: vi.fn(),
        }),
      );
      await flush();
      expect(q('slack-picker-no-suggestions')!.textContent).toMatch(/could not be read from Slack/);
      expect(container!.querySelectorAll('.slack-picker__name')).toHaveLength(3);
      expect(q<HTMLButtonElement>('slack-picker-save')!.disabled).toBe(false);
      await act(async () => {
        q<HTMLButtonElement>('slack-picker-refresh')!.click();
      });
      await flush();
      expect(refreshSlackPicker).toHaveBeenCalledWith('acc', 'suggestions');
      expect(q('slack-picker-suggestions-loading')).not.toBeNull();
      // While main searches, the picker re-reads until it settles.
      getSlackPicker.mockResolvedValue(picker('ready'));
      const reads = getSlackPicker.mock.calls.length;
      await act(async () => {
        vi.advanceTimersByTime(PICKER_POLL_MS);
      });
      await flush();
      expect(getSlackPicker.mock.calls.length).toBe(reads + 1);
      expect(q('slack-picker-suggestions-loading')).toBeNull();
      expect(q('slack-picker-no-suggestions')).toBeNull();
      await act(async () => {
        vi.advanceTimersByTime(PICKER_POLL_MS * 3);
      });
      expect(getSlackPicker.mock.calls.length).toBe(reads + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('an unread catalog is not an empty workspace: it says so, cannot be saved, and Try again reads the catalog again', async () => {
    const unavailable = { state: 'unavailable' as const, readAt: null, failedAt: 5 };
    const refreshSlackPicker = vi.fn(async () => picker('loading', { state: 'loading', readAt: null, failedAt: 5 }));
    setBriefForTests({
      getSlackPicker: vi.fn(async () => picker('unavailable', unavailable)),
      refreshSlackPicker,
      setSlackSelection: vi.fn(),
    });
    render(
      React.createElement(SlackPickerDialog, {
        accountId: 'acc',
        workspace: 'Acme',
        onClose: vi.fn(),
        onSaved: vi.fn(),
      }),
    );
    await flush();
    expect(q('slack-picker-catalog-unavailable')!.textContent).toContain('This is not an empty workspace');
    expect(container!.textContent).not.toContain('no channels');
    expect(q('slack-picker-count')).toBeNull();
    expect(q<HTMLButtonElement>('slack-picker-save')!.disabled).toBe(true);
    await act(async () => {
      q<HTMLButtonElement>('slack-picker-catalog-retry')!.click();
    });
    await flush();
    expect(refreshSlackPicker).toHaveBeenCalledWith('acc', 'catalog');
    expect(q('slack-picker-loading')).not.toBeNull();
    expect(q<HTMLButtonElement>('slack-picker-save')!.disabled).toBe(true);
  });

  it('a catalog read that succeeded with no channel can still be saved, so DMs import', async () => {
    const setSlackSelection = vi.fn(async () => ({ id: 'slack', status: 'connected' }));
    const empty: SlackPicker = {
      catalog: ready,
      suggestions: { state: 'ready', readAt: 1 },
      windowDays: 365,
      rows: [],
    };
    setBriefForTests({ getSlackPicker: vi.fn(async () => empty), setSlackSelection });
    render(
      React.createElement(SlackPickerDialog, {
        accountId: 'acc',
        workspace: 'Acme',
        onClose: vi.fn(),
        onSaved: vi.fn(),
      }),
    );
    await flush();
    expect(container!.textContent).toContain('You are in no channels in this workspace yet.');
    await act(async () => {
      q<HTMLButtonElement>('slack-picker-save')!.click();
    });
    await flush();
    expect(setSlackSelection).toHaveBeenCalledWith('acc', []);
  });

  it('focuses Not now once on open, never again when Settings re-renders it, and Escape uses the current onClose', async () => {
    const many: SlackPicker = {
      catalog: ready,
      suggestions: { state: 'ready', readAt: 1 },
      windowDays: 365,
      rows: Array.from({ length: 12 }, (_, i) => row(`C${i + 10}`)),
    };
    setBriefForTests({ getSlackPicker: vi.fn(async () => many), setSlackSelection: vi.fn() });
    const first = vi.fn();
    render(
      React.createElement(SlackPickerDialog, { accountId: 'acc', workspace: 'Acme', onClose: first, onSaved: vi.fn() }),
    );
    expect(document.activeElement?.getAttribute('data-testid')).toBe('slack-picker-close');
    await flush();
    q<HTMLInputElement>('slack-picker-filter')!.focus();
    const latest = vi.fn();
    act(() =>
      root!.render(
        React.createElement(SlackPickerDialog, {
          accountId: 'acc',
          workspace: 'Acme',
          onClose: latest,
          onSaved: vi.fn(),
        }),
      ),
    );
    expect(document.activeElement?.getAttribute('data-testid')).toBe('slack-picker-filter');
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(latest).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });

  it('describes a channel and keeps DMs selected whatever is ticked', () => {
    expect(
      channelFacts(row('G9', { kind: 'private', starred: true, muted: true, sectionName: 'Work', memberCount: 1 })),
    ).toEqual(['Private', 'Starred', 'Muted', 'Work', '1 member']);
    expect(selectionChoices([row('C1'), row('D2', { kind: 'im' })], new Set())).toEqual([
      { conversationId: 'C1', selected: false },
      { conversationId: 'D2', selected: true },
    ]);
  });
});

describe('Slack account rows and Free up space', () => {
  it('offers only what each state allows', () => {
    expect(slackAccountActions({ id: 'a', state: 'connected', count: 3 })).toEqual(['conversations', 'disconnect']);
    expect(slackAccountActions({ id: 'a', state: 'interrupted', count: 3 })).toEqual(['conversations', 'disconnect']);
    expect(slackAccountActions({ id: 'a', state: 'importing', count: 3 })).toEqual([
      'conversations',
      'cancel',
      'disconnect',
    ]);
    expect(slackAccountActions({ id: 'a', state: 'reconnect-needed', count: 3 })).toEqual([
      'sign-in',
      'conversations',
      'disconnect',
    ]);
    expect(slackAccountActions({ id: 'a', state: 'disconnected-retained', count: 3 })).toEqual(['sign-in', 'delete']);
    expect(slackAccountActions({ id: 'a', state: 'disconnected-retained', count: 0 })).toEqual(['sign-in']);
    expect(slackAccountActions({ id: 'a', state: 'cleanup-pending', count: 3 })).toEqual([]);
  });

  it('suggests Free up space only when main does, naming size and file count', () => {
    expect(reclaimLine(null)).toBeNull();
    expect(reclaimLine({ files: 3, bytes: 40 * 1024 * 1024, suggest: false })).toBeNull();
    expect(reclaimLine({ files: 1, bytes: 350 * 1024 * 1024, suggest: true })).toBe(
      '350 MB in 1 file older than 3 months, not opened in Brief for 30 days.',
    );
    expect(sizeLabel(1.5 * 1024 ** 3)).toBe('1.5 GB');
    expect(freeSpaceQuestion({ files: 2, bytes: 200 * 1024 * 1024 }, 'Acme')).toMatch(
      /copies of 2 files \(200 MB\) from Acme\? Their messages stay in Brief/,
    );
  });

  it('deletes nothing until the user confirms', () => {
    const onConfirm = vi.fn(),
      onCancel = vi.fn();
    render(
      React.createElement(SlackFreeSpaceDialog, {
        workspace: 'Acme',
        reclaim: { files: 120, bytes: 350 * 1024 * 1024 },
        pending: false,
        onConfirm,
        onCancel,
      }),
    );
    expect(q('slack-free-space-question')!.textContent).toContain('120 files (350 MB)');
    expect(document.activeElement?.textContent).toBe('Cancel');
    expect(onConfirm).not.toHaveBeenCalled();
    act(() => q<HTMLButtonElement>('slack-free-space-confirm')!.click());
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('keeps focus when re-rendered with a new onCancel, and Escape uses the newest one', () => {
    const first = vi.fn(),
      latest = vi.fn();
    const props = { workspace: 'Acme', reclaim: { files: 1, bytes: 1 }, pending: false, onConfirm: vi.fn() };
    render(React.createElement(SlackFreeSpaceDialog, { ...props, onCancel: first }));
    q<HTMLButtonElement>('slack-free-space-confirm')!.focus();
    act(() => root!.render(React.createElement(SlackFreeSpaceDialog, { ...props, onCancel: latest })));
    expect(document.activeElement?.getAttribute('data-testid')).toBe('slack-free-space-confirm');
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(latest).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });
});
