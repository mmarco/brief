// @vitest-environment jsdom
/** Inbox's check status in the top bar: the worst state wins, else the oldest check, and the card lists each account. */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SourceSyncSnapshot } from '../../../../shared/web/sourceSyncStatus';
import { setBriefForTests } from '../../lib/brief';
import { CheckStatus, checkSettingsHref, checkSummary } from './CheckStatus';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const NOW = Date.UTC(2026, 9, 1, 12);
const MIN = 60_000;
const snap = (accountId: string, extra: Partial<SourceSyncSnapshot> = {}): SourceSyncSnapshot => ({
  accountId,
  source: 'gmail',
  label: accountId,
  enabled: true,
  status: 'idle',
  lastAttemptAt: NOW,
  lastSuccessAt: NOW,
  nextEligibleAt: null,
  errorCode: null,
  filePending: 0,
  fileFailed: 0,
  projectionPending: 0,
  projectionFailed: 0,
  ...extra,
});

describe('checkSummary', () => {
  it('names the oldest check, so the label is true of every source', () => {
    expect(checkSummary([snap('a'), snap('b', { lastSuccessAt: NOW - 4 * MIN })], false, NOW)).toEqual({
      kind: 'on',
      label: 'Checked 4m ago',
    });
    expect(checkSummary([snap('a')], false, NOW)).toEqual({ kind: 'on', label: 'Checked just now' });
  });

  it('lets the worst state win: a failure, a missing permission named in full, then work in progress', () => {
    expect(checkSummary([snap('a'), snap('b', { status: 'reconnect-required' })], false, NOW)).toEqual({
      kind: 'err',
      label: 'Reconnect needed',
    });
    expect(checkSummary([snap('a', { source: 'imessage', status: 'permission-required' })], false, NOW)).toEqual({
      kind: 'need',
      label: 'Needs Full Disk Access',
    });
    expect(
      checkSummary([snap('a', { status: 'unavailable' }), snap('b', { status: 'reconnect-required' })], false, NOW),
    ).toEqual({ kind: 'err', label: '2 sources need attention' });
    expect(checkSummary([snap('a'), snap('b', { status: 'checking' })], false, NOW)).toEqual({
      kind: 'busy',
      label: 'Checking now',
    });
    expect(checkSummary([snap('a', { lastSuccessAt: null })], false, NOW)).toEqual({
      kind: 'busy',
      label: 'Waiting for first check',
    });
  });

  it('never claims a check it does not have', () => {
    expect(checkSummary([], false, NOW, false)).toEqual({ kind: 'off', label: 'Reading status…' });
    expect(checkSummary([snap('a')], true, NOW)).toEqual({ kind: 'off', label: 'Status unavailable' });
    expect(checkSummary([], false, NOW)).toEqual({ kind: 'off', label: 'No sources connected' });
    // A disconnected account's old check says nothing about the list now.
    expect(checkSummary([snap('a', { enabled: false, status: 'disconnected' })], false, NOW)).toEqual({
      kind: 'off',
      label: 'Disconnected',
    });
    expect(checkSummary([snap('a', { enabled: false, lastSuccessAt: NOW - 90 * MIN }), snap('b')], false, NOW)).toEqual(
      { kind: 'on', label: 'Checked just now' },
    );
  });

  it('sends Settings to the brand that needs the user', () => {
    expect(checkSettingsHref([snap('a'), snap('b', { source: 'whatsapp', status: 'reconnect-required' })])).toBe(
      '/settings/whatsapp',
    );
    expect(checkSettingsHref([snap('a')])).toBe('/settings');
  });
});

describe('CheckStatus', () => {
  let host: HTMLDivElement, root: Root;
  beforeEach(() => {
    setBriefForTests({
      getWhatsappHistory: async () => ({ wa: { chats: 2, exhausted: 0, reached: 1, pending: 0, unanswered: 1 } }),
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    setBriefForTests(null);
    vi.useRealTimers();
  });
  const refresh = vi.fn();
  const show = (
    rows: SourceSyncSnapshot[],
    stale = false,
    loaded = true,
    accounts = rows.map((row) => row.accountId),
  ): void =>
    act(() =>
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(CheckStatus, {
            rows,
            accounts,
            stale,
            loaded,
            choiceLabel: 'All sources',
            narrowedLabel: null,
            children: ({ status }) =>
              rows.map((row) => React.createElement('div', { key: row.accountId }, status(row.accountId))),
            onRefresh: refresh,
            now: NOW,
          }),
        ),
      ),
    );
  const trigger = (): HTMLButtonElement => host.querySelector<HTMLButtonElement>('[data-testid="inbox-sources"]')!;
  const card = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-testid="inbox-check-card"]');

  it('uses a warning shape instead of a reconnect box without losing its accessible summary', () => {
    show([snap('outlook-account', { source: 'outlook-mail', status: 'reconnect-required' })]);
    expect(trigger().getAttribute('aria-label')).toBe('Sources: All sources. Reconnect needed');
    // With no narrowing choice the trigger reads "All sources" (refine-dock-citations-and-inbox-controls D4).
    expect(trigger().querySelector('.brief-inbox__source-text')?.textContent).toBe('All sources');
    expect(trigger().textContent).not.toContain('Reconnect needed');
    expect(trigger().querySelector('[data-testid="inbox-check-warning"]')).not.toBeNull();
    expect(host.querySelector('[role="status"]')!.textContent).toContain('Reconnect needed');
  });

  it('keeps permission attention distinct from a healthy check', () => {
    show([snap('messages', { source: 'imessage', status: 'permission-required' })]);
    expect(trigger().getAttribute('data-status')).toBe('need');
    expect(trigger().getAttribute('aria-label')).toContain('Needs Full Disk Access');
    expect(trigger().querySelector('[data-testid="inbox-check-warning"]')).not.toBeNull();
    expect(trigger().textContent).not.toContain('Checked');
    show([snap('healthy')]);
    expect(trigger().querySelector('[data-testid="inbox-check-warning"]')).toBeNull();
    expect(trigger().getAttribute('aria-label')).toContain('Checked just now');
  });

  it('keeps WhatsApp history gaps separate from the connection state', async () => {
    show([snap('wa', { source: 'whatsapp' })]);
    await act(async () => trigger().click());
    const row = card()?.querySelector('[data-testid="freshness-wa"]');
    expect(row?.textContent).toContain('History incomplete');
    expect(row?.getAttribute('data-kind')).toBe('on');
  });
  it('opens Sources with per-account details, one warning and recovery', async () => {
    show([
      snap('me@gmail.com', { projectionPending: 3 }),
      snap('+14155550100', { source: 'whatsapp', status: 'reconnect-required', errorCode: 'reconnect-required' }),
    ]);
    expect(trigger().getAttribute('aria-label')).toBe('Sources: All sources. Reconnect needed');
    expect(trigger().querySelectorAll('.brief-source-logo')).toHaveLength(0);
    expect(trigger().querySelectorAll('[data-testid="inbox-check-warning"]')).toHaveLength(1);
    expect(card()).toBeNull();
    await act(async () => trigger().click());
    const sheet = card()!;
    expect(sheet.querySelector('[data-testid="freshness-me@gmail.com"]')!.textContent).toContain('Checked just now');
    expect(sheet.querySelector('[data-testid="freshness-me@gmail.com"]')!.textContent).toContain(
      'Search update: 3 pending',
    );
    expect(
      sheet.querySelector('[data-testid="freshness-+14155550100"] .inbox-sources__status-detail')!.textContent,
    ).toBe('Reconnect needed: sign in again to continue');
    expect(sheet.querySelector('a.inbox-check__settings')!.getAttribute('href')).toBe('/settings/whatsapp');
  });

  it('keeps missing or stale health distinct from a successful check, and calls refresh once', async () => {
    show([snap('mail')], true);
    await act(async () => trigger().click());
    expect(card()?.textContent).toContain('Status unavailable');
    expect(card()?.textContent).not.toContain('Checked just now');
    await act(async () => card()?.querySelector<HTMLButtonElement>('[data-testid="inbox-refresh"]')?.click());
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(card()).toBeNull();
    show([snap('mail')], false, false);
    await act(async () => trigger().click());
    expect(card()?.textContent).toContain('Reading status…');
  });

  it('keeps partial health unavailable and offers recovery for disconnected accounts', async () => {
    show([snap('healthy')], false, true, ['healthy', 'missing']);
    expect(trigger().getAttribute('aria-label')).toContain('Some status unavailable');
    show([snap('healthy'), snap('offline', { source: 'whatsapp', enabled: false, status: 'disconnected' })]);
    await act(async () => trigger().click());
    expect(card()?.textContent).toContain('Disconnected');
    expect(card()?.querySelector('a')?.getAttribute('href')).toBe('/settings/whatsapp');
  });

  it('opens after a moment of mouse hover and closes when the pointer leaves', async () => {
    vi.useFakeTimers();
    show([snap('me@gmail.com')]);
    const anchor = host.querySelector<HTMLElement>('.inbox-sources')!;
    act(() => {
      anchor.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
    });
    // React maps pointerenter from pointerover/pointerout pairs.
    act(() => {
      anchor.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
    });
    act(() => {
      vi.advanceTimersByTime(399);
    });
    expect(card()).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(card()).not.toBeNull();
    act(() => {
      anchor.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' }));
      anchor.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
    });
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(card()).toBeNull();
  });

  // Value: protects=a click on a hover-opened card keeps it open until dismissed; fails_when=the trigger's click toggles the hover-opened card shut; why_new=hover and click were tested only apart; seam=none
  it('keeps a hover-opened card open when it is clicked, and the pointer leaving no longer closes it', () => {
    vi.useFakeTimers();
    show([snap('me@gmail.com')]);
    const anchor = host.querySelector<HTMLElement>('.inbox-sources')!;
    act(() => {
      anchor.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
    });
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(card()).not.toBeNull();
    act(() => trigger().click());
    expect(card()).not.toBeNull();
    act(() => {
      anchor.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' }));
    });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(card()).not.toBeNull();
  });
});

// Value: protects=the Inbox Sources popover, which already reports source problems, offers Repair sign-ins with the count
// (add-browser-session-sources D17); fails_when=the popover drops the action or shows it with no account to repair;
// why_new=task 3.14; seam=none
describe('Repair sign-ins in the Sources popover', () => {
  const candidate = (key: string) =>
    ({ account: { provider: 'google', accountKey: key }, label: key, state: 'sign-in-needed' }) as const;
  const renderOpen = (candidates: readonly ReturnType<typeof candidate>[]) => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    act(() =>
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(CheckStatus, {
            rows: [snap('a', { status: 'reconnect-required' })],
            accounts: ['a'],
            stale: false,
            choiceLabel: 'All sources',
            narrowedLabel: null,
            onRefresh: () => undefined,
            now: NOW,
            repair: { candidates, progress: null, onStart: () => undefined },
            children: () => null,
          }),
        ),
      ),
    );
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="inbox-sources"]')!.click());
    return { root, host };
  };

  it('offers the action with the count when an account needs sign-in, and nothing without one', () => {
    // Spec: scenario "Repair is offered with a count".
    const open = renderOpen([candidate('ada@example.com'), candidate('carol@example.com')]);
    expect(document.querySelector('[data-testid="repair-sign-ins-start"]')?.textContent).toBe('Repair sign-ins (2)');
    act(() => open.root.unmount());
    open.host.remove();
    const none = renderOpen([]);
    expect(document.querySelector('[data-testid="inbox-check-card"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="repair-sign-ins-start"]')).toBeNull();
    act(() => none.root.unmount());
    none.host.remove();
  });
});
