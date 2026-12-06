// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Preferences } from '../../../shared/web/types.js';
import { brief, setBriefForTests } from './brief.js';
import { useSettingsActions, type SettingsActions } from './useSettingsActions.js';
import { inboxWarmKey, warmPages } from './warmPages.js';
import { inboxFilterCounts } from './useInboxFilterCounts.js';
import { MICROSOFT_SIGN_IN_ADMIN_TEXT, MICROSOFT_UNAVAILABLE } from '../../../shared/web/microsoft.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
let actions: SettingsActions;
const connectConnector = vi.fn(async (id: string, _options?: object) => ({ id, status: 'connected' as const }));
const cancelConnect = vi.fn(async (_id: string, _options?: object) => undefined);
const disconnectConnector = vi.fn(async (_id: string, _options?: object) => ({}));
const deleteSourceData = vi.fn(async (_id: string, _options?: object) => ({}));
const retrySourceRetention = vi.fn(async (_id: string) => 'completed');
const slackSignInWithBrowser = vi.fn(async (_target: object) => ({ id: 'slack', status: 'connected' as const }));
const setSlackWindow = vi.fn(async () => ({ id: 'slack', status: 'connected' as const }));
const enableMailSending = vi.fn(async (_accountId: string): Promise<{ allowed: boolean; busy?: true }> => ({
  allowed: true,
}));
const allowStarSync = vi.fn(async (_target: object): Promise<{ allowed: boolean; busy?: true }> => ({
  allowed: true,
}));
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
    slackSignInWithBrowser,
    enableMailSending,
    allowStarSync,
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

  // Value: protects=Enable sending asks main for that account's compose grant, re-reads status after a grant so the
  // entry shows Sending allowed, and leaves a refusal or a busy sign-in on that entry only; fails_when=the request names
  // another account, status is not re-read, or a notice lands on the wrong entry or outlives a grant;
  // why_new=add-gmail-compose 6.6; seam=brief()
  // Value: protects=Allow star sync asks main for that account's star-sync grant and keeps its answer on that entry;
  // fails_when=it asks by record, for another account, or a notice outlives a grant; why_new=complete-uat-ws03 4.4
  it('allows Gmail star sync for one account and keeps its answer on that entry', async () => {
    allowStarSync.mockResolvedValueOnce({ allowed: false });
    await act(async () => actions.onAllowGmailStarSync('acct-1', 'me@gmail.com'));
    expect(allowStarSync).toHaveBeenLastCalledWith({ accountId: 'acct-1' });
    expect(actions.gmailStarSyncNotices).toEqual({ 'acct-1': 'Star sync is not allowed for me@gmail.com.' });
    expect(enableMailSending).not.toHaveBeenCalled();
    const reads = listConnectorStatus.mock.calls.length;
    await act(async () => actions.onAllowGmailStarSync('acct-1', 'me@gmail.com'));
    expect(listConnectorStatus.mock.calls.length).toBeGreaterThan(reads);
    expect(actions.gmailStarSyncNotices).toEqual({});
    expect(actions.busy).toBe(false);
  });

  // Value: protects=Outlook's Allow star sync asks main for that account and keeps its answer, admin approval included,
  // on that entry; fails_when=it asks by record or for another account, or a notice outlives a grant;
  // why_new=complete-uat-ws03-chat-threads-stars 5.3
  it('allows Outlook star sync for one account and keeps its answer on that entry', async () => {
    allowStarSync.mockResolvedValueOnce({ allowed: false, needsAdminApproval: true } as { allowed: boolean });
    await act(async () => actions.onAllowOutlookStarSync('acct-2', 'me@contoso.com'));
    expect(allowStarSync).toHaveBeenLastCalledWith({ accountId: 'acct-2' });
    expect(actions.outlookStarSyncNotices).toEqual({
      'acct-2': 'An administrator must approve star sync for me@contoso.com.',
    });
    expect(actions.gmailStarSyncNotices).toEqual({});
    const reads = listConnectorStatus.mock.calls.length;
    await act(async () => actions.onAllowOutlookStarSync('acct-2', 'me@contoso.com'));
    expect(listConnectorStatus.mock.calls.length).toBeGreaterThan(reads);
    expect(actions.outlookStarSyncNotices).toEqual({});
    expect(actions.busy).toBe(false);
  });

  it('enables Gmail sending for one account and keeps its answer on that entry', async () => {
    enableMailSending.mockResolvedValueOnce({ allowed: false, busy: true });
    await act(async () => actions.onEnableGmailSending('acct-1', 'me@gmail.com'));
    expect(enableMailSending).toHaveBeenLastCalledWith('acct-1');
    expect(actions.gmailSendingNotices).toEqual({
      'acct-1': 'Another Google sign-in is in progress. Try again when it finishes.',
    });
    enableMailSending.mockResolvedValueOnce({ allowed: false });
    await act(async () => actions.onEnableGmailSending('acct-2', 'me@work.com'));
    expect(actions.gmailSendingNotices['acct-2']).toBe('Sending is not allowed for me@work.com.');
    enableMailSending.mockRejectedValueOnce(new Error('ipc'));
    await act(async () => actions.onEnableGmailSending('acct-2', 'me@work.com'));
    expect(actions.gmailSendingNotices['acct-2']).toBe('Sending is not allowed for me@work.com.');
    expect(actions.error).toBeNull();
    const reads = listConnectorStatus.mock.calls.length;
    await act(async () => actions.onEnableGmailSending('acct-1', 'me@gmail.com'));
    expect(listConnectorStatus.mock.calls.length).toBeGreaterThan(reads);
    expect(actions.gmailSendingNotices).toEqual({ 'acct-2': 'Sending is not allowed for me@work.com.' });
    expect(actions.busy).toBe(false);
    expect(actions.connectingId).toBeNull();
  });

  // Value: protects=Outlook Mail's Settings requests: an account's action carries its key, Add carries the chosen window,
  // and a blocked or unavailable sign-in is left to the Microsoft page rather than repeated as a page error;
  // fails_when=connectOutlook drops the key or window, or the page shows the same words twice; why_new=add-microsoft-outlook-mail
  // 9.2 review; seam=brief()
  it('connects Outlook Mail with the chosen account or new window, and leaves sign-in refusals to the Microsoft page', async () => {
    await act(async () => actions.onConnect('outlook-mail', 'tenant:me@contoso.com'));
    expect(connectConnector).toHaveBeenLastCalledWith('outlook-mail', { accountKey: 'tenant:me@contoso.com' });
    await act(async () => actions.setOutlookBackfillDays(180));
    await act(async () => actions.onConnect('outlook-mail'));
    expect(connectConnector).toHaveBeenLastCalledWith('outlook-mail', { backfillDays: 180 });
    for (const error of [MICROSOFT_SIGN_IN_ADMIN_TEXT, MICROSOFT_UNAVAILABLE]) {
      connectConnector.mockResolvedValueOnce({ id: 'outlook-mail', status: 'not-connected', error } as never);
      await act(async () => actions.onConnect('outlook-mail'));
      expect(actions.error, error).toBeNull();
    }
    connectConnector.mockResolvedValueOnce({
      id: 'outlook-mail',
      status: 'not-connected',
      error: 'Other failure',
    } as never);
    await act(async () => actions.onConnect('outlook-mail'));
    expect(actions.error).toBe('Other failure');
  });

  it('connects each Apple path only after its consent choice', async () => {
    await act(async () => actions.onConnect('apple-calendar', 'calendar-account:work'));
    expect(connectConnector).toHaveBeenCalledWith('apple-calendar', { accountKey: 'calendar-account:work' });
    await act(async () => actions.onConnect('apple-contacts'));
    expect(connectConnector).not.toHaveBeenCalledWith('apple-contacts');
    await act(async () => actions.onContinueExplainer());
    expect(connectConnector).toHaveBeenCalledWith('apple-contacts');
    await act(async () => actions.onConnect('apple-notes'));
    expect(connectConnector).toHaveBeenCalledWith('apple-notes');
    await act(async () => actions.onConnect('apple-mail'));
    expect(connectConnector).toHaveBeenCalledWith('apple-mail', { backfillDays: actions.mailBackfillDays });
    await act(async () => actions.onConnect('imessage'));
    expect(connectConnector).toHaveBeenCalledWith('imessage', { backfillDays: actions.imessageBackfillDays });
  });

  it('waits for Full Disk Access before connecting Apple Mail, Notes or Messages', async () => {
    Object.assign(brief(), {
      getPreferences: async () => ({ permissions: { full_disk_access: 'denied' } }) as Preferences,
    });
    await act(async () => root.render(null));
    await act(async () => root.render(React.createElement(Probe)));
    for (const source of ['apple-mail', 'apple-notes', 'imessage'] as const) {
      await act(async () => actions.onConnect(source));
      expect(actions.pendingFdaConnect).toBe(source);
      expect(connectConnector).not.toHaveBeenCalled();
    }
  });

  it('starts WhatsApp pairing and delegates vault picking with its context', async () => {
    await act(async () => actions.onConnect('whatsapp', 'whatsapp:+14155551234'));
    expect(actions.whatsappPairing).toEqual({ relink: '+14155551234' });
    expect(connectConnector).toHaveBeenCalledWith('whatsapp', { accountKey: 'whatsapp:+14155551234' });
    await act(async () =>
      actions.onObsidian(async () => {
        await connectConnector('obsidian', { context: 'work' });
      }),
    );
    expect(connectConnector).toHaveBeenCalledWith('obsidian', { context: 'work' });
  });

  it('opens Slack sign-in, starts the selected account and saves its import window', async () => {
    await act(async () => actions.onConnect('slack'));
    expect(actions.slackSignIn).toEqual({});
    expect(connectConnector).not.toHaveBeenCalledWith('slack', expect.anything());
    await act(async () => actions.startSlackSignIn('attempt-1'));
    expect(connectConnector).toHaveBeenCalledWith('slack', {
      backfillDays: actions.slackBackfillDays,
      signInId: 'attempt-1',
    });
    await act(async () => actions.onSlackWindow('account-1', 90));
    expect(setSlackWindow).toHaveBeenCalledWith('account-1', 90);
  });

  it('starts a browser Slack sign-in for a new workspace and for Sign in again', async () => {
    await act(async () => actions.onConnect('slack'));
    await act(async () => actions.startSlackSignIn('attempt-1', 'browser'));
    expect(slackSignInWithBrowser).toHaveBeenCalledWith({
      backfillDays: actions.slackBackfillDays,
      signInId: 'attempt-1',
    });
    await act(async () => actions.onConnect('slack', 'slack:T1:U1'));
    await act(async () => actions.startSlackSignIn('attempt-2', 'browser'));
    expect(slackSignInWithBrowser).toHaveBeenLastCalledWith({ accountKey: 'slack:T1:U1', signInId: 'attempt-2' });
    expect(connectConnector).not.toHaveBeenCalledWith('slack', expect.anything());
  });

  it('reconnects one Slack identity and cancels the chosen brand request', async () => {
    await act(async () => actions.onConnect('slack', 'slack:T1:U1'));
    expect(actions.slackSignIn).toEqual({
      accountKey: 'slack:T1:U1',
      workspace: 'slack:T1:U1',
      user: 'U1',
    });
    await act(async () => actions.startSlackSignIn('attempt-2'));
    expect(connectConnector).toHaveBeenCalledWith('slack', { accountKey: 'slack:T1:U1', signInId: 'attempt-2' });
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
});
