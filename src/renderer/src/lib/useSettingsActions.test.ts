// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Preferences } from '../../../shared/web/types.js';
import type { SlackSignInEvent } from '../../../shared/web/slack';
import { brief, setBriefForTests } from './brief.js';
import { useSettingsActions, type SettingsActions } from './useSettingsActions.js';
import { inboxWarmKey, warmPages } from './warmPages.js';
import { inboxFilterCounts } from './useInboxFilterCounts.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
let actions: SettingsActions;
const connectConnector = vi.fn(async (id: string, _options?: object) => ({ id, status: 'connected' as const }));
const cancelConnect = vi.fn(async (_id: string, _options?: object) => undefined);
const disconnectConnector = vi.fn(async (_id: string, _options?: object) => ({}));
const deleteSourceData = vi.fn(async (_id: string, _options?: object) => ({}));
const retrySourceRetention = vi.fn(async (_id: string) => 'completed');
/** The renderer's Slack sign-in listener, as main's `onSlackSignIn` events reach it. */
let slackSignIn: (event: SlackSignInEvent) => void = () => undefined;
const setSlackWindow = vi.fn(async () => ({ id: 'slack', status: 'connected' as const }));
const listConnectorStatus = vi.fn(async () => []);

function Probe(): null {
  actions = useSettingsActions();
  return null;
}

beforeEach(async () => {
  vi.clearAllMocks();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const prefs = { permissions: { full_disk_access: 'granted' } } as Preferences;
  setBriefForTests({
    getPreferences: async () => prefs,
    listConnectorStatus,
    listSourceSyncStatus: async () => [],
    getAppBundlePath: async () => '/Brief.app',
    onConnectorStatusChanged: () => () => undefined,
    connectConnector,
    cancelConnect,
    disconnectConnector,
    deleteSourceData,
    retrySourceRetention,
    setSlackWindow,
    onSlackSignIn: (cb: (event: SlackSignInEvent) => void) => {
      slackSignIn = cb;
      return () => undefined;
    },
    browserSignedInChoices: async () => [],
  });
  await act(async () => root.render(React.createElement(Probe)));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setBriefForTests(null);
});

describe('Settings action requests', () => {
  it('requests interactive shared Google permissions explicitly without changing ordinary Connect', async () => {
    await act(async () => actions.onConnect('gmail', 'person@example.com', true));
    expect(connectConnector).toHaveBeenCalledWith('gmail', {
      accountKey: 'person@example.com',
      googlePermissions: true,
    });
  });
  it('connects Google sources with the chosen account or new Gmail window and cancels one account', async () => {
    await act(async () => actions.onConnect('google-drive', 'person@example.com'));
    expect(connectConnector).toHaveBeenCalledWith('google-drive', { accountKey: 'person@example.com' });
    await act(async () => actions.onConnect('gmail'));
    expect(connectConnector).toHaveBeenCalledWith('gmail', { backfillDays: actions.gmailBackfillDays });
    await act(async () => actions.onCancelConnect('gmail', 'account-1'));
    expect(cancelConnect).toHaveBeenCalledWith('gmail', { accountId: 'account-1' });
  });

  // Value: protects=Outlook Mail's Settings requests: an account's action carries its key, Add carries the chosen window,
  // and a refused sign-in shows as a page error; fails_when=connectOutlook drops the key or window, or hides a refusal;
  // why_new=add-microsoft-outlook-mail 9.2 review; seam=brief()
  it('connects Outlook Mail with the chosen account or new window, and shows a refused sign-in', async () => {
    await act(async () => actions.onConnect('outlook-mail', 'tenant:me@contoso.com'));
    expect(connectConnector).toHaveBeenLastCalledWith('outlook-mail', { accountKey: 'tenant:me@contoso.com' });
    await act(async () => actions.setOutlookBackfillDays(180));
    await act(async () => actions.onConnect('outlook-mail'));
    expect(connectConnector).toHaveBeenLastCalledWith('outlook-mail', { backfillDays: 180 });
    connectConnector.mockResolvedValueOnce({
      id: 'outlook-mail',
      status: 'not-connected',
      error: 'Other failure',
    } as never);
    await act(async () => actions.onConnect('outlook-mail'));
    expect(actions.error).toBe('Other failure');
  });

  // Value: protects=the Apple sources sign in the 1 Apple Account in Chrome with no macOS step, and Messages connects with
  // its window (add-browser-session-sources D12, task 12.1); fails_when=Connect of an iCloud source waits for a macOS
  // step, or a source loses its window or account; seam=brief()
  it('connects the Apple sources with no macOS step, and Messages with its window', async () => {
    await act(async () => actions.onConnect('apple-calendar', 'calendar-account:work'));
    expect(connectConnector).toHaveBeenCalledWith('apple-calendar', { accountKey: 'calendar-account:work' });
    await act(async () => actions.onConnect('apple-calendar'));
    expect(connectConnector).toHaveBeenCalledWith('apple-calendar');
    await act(async () => actions.onConnect('apple-contacts'));
    expect(connectConnector).toHaveBeenCalledWith('apple-contacts');
    await act(async () => actions.onConnect('apple-notes'));
    expect(connectConnector).toHaveBeenCalledWith('apple-notes');
    await act(async () => actions.onConnect('apple-mail'));
    expect(connectConnector).toHaveBeenCalledWith('apple-mail', { backfillDays: actions.mailBackfillDays });
    await act(async () => actions.onConnect('imessage'));
    expect(connectConnector).toHaveBeenCalledWith('imessage', { backfillDays: actions.imessageBackfillDays });
  });

  // Value: protects=only Messages waits for Full Disk Access (first-run-setup "Full Disk Access is guided");
  // fails_when=an iCloud source waits for Full Disk Access, or Messages connects without it; seam=brief()
  it('waits for Full Disk Access before connecting Messages only', async () => {
    Object.assign(brief(), {
      getPreferences: async () => ({ permissions: { full_disk_access: 'denied' } }) as Preferences,
    });
    await act(async () => root.render(null));
    await act(async () => root.render(React.createElement(Probe)));
    await act(async () => actions.onConnect('imessage'));
    expect(actions.pendingFdaConnect).toBe(true);
    expect(connectConnector).not.toHaveBeenCalled();
    await act(async () => actions.onCancelFda());
    expect(actions.pendingFdaConnect).toBe(false);
    for (const source of ['apple-mail', 'apple-notes'] as const) {
      await act(async () => actions.onConnect(source));
      expect(actions.pendingFdaConnect).toBe(false);
      expect(connectConnector).toHaveBeenLastCalledWith(
        source,
        ...(source === 'apple-mail' ? [{ backfillDays: actions.mailBackfillDays }] : []),
      );
    }
  });

  it('starts WhatsApp pairing and delegates vault picking with its context', async () => {
    await act(async () => actions.onConnect('whatsapp', 'whatsapp:+14155551234'));
    expect(connectConnector).toHaveBeenCalledWith('whatsapp', { accountKey: 'whatsapp:+14155551234' });
    await act(async () =>
      actions.onObsidian(async () => {
        await connectConnector('obsidian', { context: 'work' });
      }),
    );
    expect(connectConnector).toHaveBeenCalledWith('obsidian', { context: 'work' });
  });

  it('signs in to a new Slack workspace in the browser, opens its picker on done and saves its import window', async () => {
    await act(async () => actions.onConnect('slack'));
    expect(connectConnector).toHaveBeenCalledWith('slack', { backfillDays: actions.slackBackfillDays });
    expect(actions.slackPicker).toBeNull();
    // The picker opens when main says the sign-in is done, before any history is read.
    act(() => slackSignIn({ state: 'done', workspace: 'Acme', accountId: 'account-1' }));
    expect(actions.slackPicker).toEqual({ accountId: 'account-1', workspace: 'Acme' });
    await act(async () => actions.onSlackWindow('account-1', 90));
    expect(setSlackWindow).toHaveBeenCalledWith('account-1', 90);
  });

  it('says why a Slack sign-in failed', async () => {
    await act(async () => actions.onConnect('slack', 'slack:T1:U1'));
    act(() => slackSignIn({ state: 'failed', error: 'cleanup-pending' }));
    expect(actions.error).toBe(
      'This workspace’s earlier Disconnect or deletion has not finished yet. Retry it in Settings, then sign in again.',
    );
    expect(actions.slackPicker).toBeNull();
  });

  it('reconnects one Slack identity and cancels the chosen brand request', async () => {
    await act(async () => actions.onConnect('slack', 'slack:T1:U1'));
    expect(connectConnector).toHaveBeenCalledWith('slack', { accountKey: 'slack:T1:U1' });
    for (const source of ['slack', 'whatsapp', 'obsidian', 'apple-mail']) {
      await act(async () => actions.onCancelConnect(source, `${source}-account`));
      expect(cancelConnect).toHaveBeenCalledWith(source, { accountId: `${source}-account` });
    }
  });

  it('requires a retention choice before disconnect and retries an unfinished operation', async () => {
    await act(async () => actions.onDisconnect('gmail'));
    expect(actions.retention).toMatchObject({ source: 'gmail', mode: 'disconnect' });
    expect(disconnectConnector).not.toHaveBeenCalled();
    await act(async () => actions.onRetentionConfirm('keep'));
    expect(disconnectConnector).toHaveBeenCalledWith('gmail', { retention: 'keep' });
    await act(async () => actions.onRetryRetention('gmail', 'operation-1'));
    expect(retrySourceRetention).toHaveBeenCalledWith('operation-1');
    await act(async () => actions.setRetention({ source: 'gmail', mode: 'delete', key: 1 }));
    await act(async () => actions.onRetentionConfirm('delete'));
    expect(deleteSourceData).toHaveBeenCalledWith('gmail', undefined);
    await act(async () =>
      actions.setRetention({ source: 'slack', mode: 'disconnect', key: 2, accountId: 'slack-account' }),
    );
    await act(async () => actions.onRetentionConfirm('delete'));
    expect(disconnectConnector).toHaveBeenCalledWith('slack', {
      retention: 'delete',
      accountId: 'slack-account',
    });
  });

  // speed-inbox-and-unread D3: main announces the removal later, so the window drops its warm pages first; the
  // Inbox counts the same way (consolidate-inbox-filters Review Focus 2: a removing account never appears in a count).
  it('drops the warm pages and Inbox counts and pauses their reads before main hears a Disconnect, keep or delete, or a Delete', async () => {
    const warm = inboxWarmKey({ mode: 'standard', unread: false }),
      // A warm page of the saved source choice (Email only) goes the same way as All sources'.
      email = inboxWarmKey({ mode: 'standard', unread: true, group: 'email' });
    const seen: Array<[string, boolean]> = [];
    const fill = () => {
      warmPages.set(warm, { items: [], nextCursor: null }, ['account-1']);
      warmPages.set(email, { items: [], nextCursor: null }, ['account-1']);
      inboxFilterCounts.accept([
        {
          source: 'gmail',
          accountId: 'account-1',
          all: 2,
          unread: 1,
          threadsWithNewReplies: 0,
          starred: 0,
          drafts: 0,
          sent: 0,
        },
      ]);
    };
    const dropped = () =>
      warmPages.get(warm) === undefined &&
      warmPages.get(email) === undefined &&
      warmPages.isPaused() &&
      inboxFilterCounts.snapshot().rows === null &&
      inboxFilterCounts.isPaused();
    disconnectConnector.mockImplementation(async (id: string) => {
      seen.push([`disconnect ${id}`, dropped()]);
      return {};
    });
    deleteSourceData.mockImplementation(async (id: string) => {
      seen.push([`delete ${id}`, dropped()]);
      return {};
    });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    for (const choice of ['keep', 'delete'] as const) {
      fill();
      await act(async () =>
        actions.setRetention({ source: 'gmail', mode: 'disconnect', key: 1, accountId: 'account-1' }),
      );
      await act(async () => actions.onRetentionConfirm(choice));
    }
    fill();
    await act(async () => actions.setRetention({ source: 'slack', mode: 'delete', key: 2, accountId: 'account-1' }));
    await act(async () => actions.onRetentionConfirm('delete'));
    // A source without the retention dialog disconnects directly.
    fill();
    await act(async () => actions.onDisconnect('other-source'));
    // A retry can resume an unfinished Delete, so it pauses the same way.
    fill();
    retrySourceRetention.mockImplementationOnce(async (id: string) => {
      seen.push([`retry ${id}`, dropped()]);
      return 'completed';
    });
    await act(async () => actions.onRetryRetention('gmail', 'operation-2'));
    expect(seen).toEqual([
      ['disconnect gmail', true],
      ['disconnect gmail', true],
      ['delete slack', true],
      ['disconnect other-source', true],
      ['retry operation-2', true],
    ]);
    expect(warmPages.isPaused()).toBe(false);
    expect(inboxFilterCounts.isPaused()).toBe(false);
    confirm.mockRestore();
    disconnectConnector.mockImplementation(async () => ({}));
    deleteSourceData.mockImplementation(async () => ({}));
    inboxFilterCounts.clear();
    warmPages.clear();
  });

  it('keeps warm reads paused until a slow Disconnect settles, and resumes after a failure', async () => {
    let finish!: (value: object) => void;
    disconnectConnector.mockImplementationOnce(() => new Promise((done) => (finish = done)));
    await act(async () => actions.setRetention({ source: 'gmail', mode: 'disconnect', key: 3, accountId: 'a' }));
    let pending!: Promise<void>;
    await act(async () => {
      pending = actions.onRetentionConfirm('keep');
    });
    expect(warmPages.isPaused()).toBe(true);
    expect(inboxFilterCounts.isPaused()).toBe(true);
    await act(async () => {
      finish({});
      await pending;
    });
    expect(warmPages.isPaused()).toBe(false);
    expect(inboxFilterCounts.isPaused()).toBe(false);
    deleteSourceData.mockImplementationOnce(async () => {
      throw new Error('worker gone');
    });
    await act(async () => actions.setRetention({ source: 'gmail', mode: 'delete', key: 4 }));
    await act(async () => actions.onRetentionConfirm('delete'));
    expect(warmPages.isPaused()).toBe(false);
    expect(inboxFilterCounts.isPaused()).toBe(false);
    warmPages.clear();
  });

  // Value: protects=source-item-resilience "A row reports each failure by its kind" on the Settings banner;
  // fails_when=the banner shows "Error invoking remote method …", the class name or the code; seen=the Slack Electron spec.
  it('shows a refused Delete as a plain sentence on the banner', async () => {
    deleteSourceData.mockImplementationOnce(async () => {
      throw new Error(
        "Error invoking remote method 'brief:deleteSourceData': SourceContractError: disconnect-pending: Retry the unfinished disconnection in Settings first",
      );
    });
    await act(async () => actions.setRetention({ source: 'slack', mode: 'delete', key: 5, accountId: 'a' }));
    await act(async () => actions.onRetentionConfirm('delete'));
    expect(actions.error).toBe('Brief has not finished a disconnection of this account. Select Retry on it first.');
  });

  it('coalesces returns to Settings during a connector read into one fresh read', async () => {
    let release!: () => void;
    listConnectorStatus.mockImplementationOnce(
      () =>
        new Promise<never[]>((resolve) => {
          release = () => resolve([]);
        }),
    );
    const calls = listConnectorStatus.mock.calls.length;
    await act(async () => {
      const read = actions.refresh();
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('focus'));
      release();
      await read;
    });
    expect(listConnectorStatus.mock.calls.length).toBe(calls + 2);
  });

  // Value: protects=Settings recovers by itself after a status read that failed (a slow retrieval worker);
  // fails_when=one failed listConnectorStatus leaves Settings on "Status unavailable" until the user selects Retry;
  // why_new=dev build on a busy profile stayed unavailable (2026-12-15); seam=brief()
  it('reads the connector status again by itself after a failed read', async () => {
    vi.useFakeTimers();
    try {
      listConnectorStatus.mockRejectedValueOnce(new Error('source-status-timeout'));
      await act(async () => actions.refresh());
      expect(actions.statusAvailability).toBe('unavailable');
      const calls = listConnectorStatus.mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(listConnectorStatus.mock.calls.length).toBe(calls + 1);
      expect(actions.statusAvailability).toBe('current');
    } finally {
      vi.useRealTimers();
    }
  });
});
