// @vitest-environment jsdom
/**
 * Slack's Settings parts (add-slack-source): the sign-in dialog (disclosure
 * first, state from onSlackSignIn, the pasted link), the channel picker
 * (ranked, starred pre-checked, DMs included, suggestions unavailable), the
 * account actions and Free up space.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SLACK_BROWSER_DISCLOSURE, SLACK_DISCLOSURE, SLACK_LINK_REFUSED, SlackSignInDialog } from './SlackSignInDialog';
import { PICKER_POLL_MS, SlackPickerDialog, channelFacts, selectionChoices } from './SlackPickerDialog';
import { SlackFreeSpaceDialog } from './SlackFreeSpaceDialog';
import { freeSpaceQuestion, reclaimLine, sizeLabel, slackAccountActions } from './SlackAccountRows';
import { slackUserOf } from '../../lib/useSettingsActions';
import {
  SLACK_SIGN_IN_MESSAGES,
  type SlackPicker,
  type SlackPickerRow,
  type SlackSignInEvent,
} from '../../../../shared/web/slack';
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

/** The ids the dialog gives its next attempts (main echoes the id on every event of that attempt). */
function nextIds(...ids: string[]): void {
  const spy = vi.spyOn(globalThis.crypto, 'randomUUID');
  for (const id of ids) spy.mockReturnValueOnce(id as ReturnType<Crypto['randomUUID']>);
}

function fakeSignIn(extra: Record<string, unknown> = {}): { emit: (e: SlackSignInEvent) => void } {
  const state: { emit: (e: SlackSignInEvent) => void } = { emit: () => undefined };
  setBriefForTests({
    onSlackSignIn: (cb: (e: SlackSignInEvent) => void) => {
      state.emit = cb;
      return () => undefined;
    },
    ...extra,
  });
  return state;
}

describe('SlackSignInDialog', () => {
  // Value: protects=the sign-in copy stays true beside the paste-a-session path, and user-facing errors carry no developer instructions or dead codes; fails_when=the disclosure claims a window-only sign-in, helper-missing names an npm script, or 'cancelled' returns as an error; why_new=review findings on the Slack sign-in copy; seam=none
  it("says both ways to sign in are the user's own, and its errors are product sentences", () => {
    fakeSignIn();
    render(
      React.createElement(SlackSignInDialog, {
        onStart: vi.fn(),
        onCancel: vi.fn(),
        onClose: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    expect(SLACK_DISCLOSURE).toMatch(/in a window of its own, or with a session you copy from your own browser/);
    const text = container!.textContent!;
    expect(text).toMatch(/never reads another browser’s storage by itself: a session you paste is one you copied/);
    expect(text).not.toMatch(/never reads another browser’s sign-in/);
    expect(SLACK_SIGN_IN_MESSAGES['helper-missing']).toBe(
      'The Slack helper is missing from this copy of Brief, so it cannot sign in.',
    );
    expect(Object.values(SLACK_SIGN_IN_MESSAGES).join(' ')).not.toMatch(/npm|slacrawl/);
    expect(Object.keys(SLACK_SIGN_IN_MESSAGES)).not.toContain('cancelled');
  });

  it('states the disclosure before anything starts, and starts only when the user continues', () => {
    fakeSignIn();
    const onStart = vi.fn();
    render(React.createElement(SlackSignInDialog, { onStart, onCancel: vi.fn(), onClose: vi.fn(), onDone: vi.fn() }));
    const disclosure = q('slack-disclosure')!.textContent!;
    expect(disclosure).toBe(SLACK_DISCLOSURE);
    expect(disclosure).toMatch(/signs in as you, with your own Slack session/);
    expect(disclosure).toMatch(/reads the conversations you choose to import/);
    expect(disclosure).toMatch(/When you choose Send, Brief sends your text and selected person mentions/);
    // add-emoji-reactions-and-picker D8: the disclosure names reactions before any sign-in step.
    const reactions = 'When you choose a reaction, Brief adds or removes your own reaction on that message as you.';
    expect(disclosure).toContain(` thread as you. ${reactions} Your workspace’s administrators`);
    expect(SLACK_BROWSER_DISCLOSURE).toContain(reactions);
    expect(disclosure).toMatch(/administrators can see this session/);
    expect(onStart).not.toHaveBeenCalled();
    act(() => q<HTMLButtonElement>('slack-sign-in-start')!.click());
    expect(onStart).toHaveBeenCalledTimes(1);
    // The attempt's id, in the contract's shape, for main to echo.
    expect(onStart.mock.calls[0]![0]).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  });

  it('follows the sign-in states, loads a pasted link through main and shows a refusal, then opens the picker on done', async () => {
    const slackSignInLink = vi.fn(async (url: string) => ({ ok: url.startsWith('https://acme.slack.com/') }));
    const fake = fakeSignIn({ slackSignInLink });
    const onDone = vi.fn(),
      onCancel = vi.fn();
    render(React.createElement(SlackSignInDialog, { onStart: vi.fn(), onCancel, onClose: vi.fn(), onDone }));
    nextIds('s');
    act(() => q<HTMLButtonElement>('slack-sign-in-start')!.click());
    act(() => fake.emit({ signInId: 's', state: 'opened' }));
    expect(q('slack-sign-in-open')).not.toBeNull();
    expect(container!.textContent).toContain('Sign in on mobile');
    const input = q<HTMLInputElement>('slack-sign-in-link')!;
    const type = (value: string): void =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    type('https://evil.example.com/signin');
    await act(async () => {
      q<HTMLButtonElement>('slack-sign-in-link-load')!.click();
    });
    await flush();
    expect(slackSignInLink).toHaveBeenLastCalledWith('https://evil.example.com/signin');
    expect(q('slack-sign-in-link-note')!.textContent).toBe(SLACK_LINK_REFUSED);
    type('https://acme.slack.com/z-app-1-2');
    await act(async () => {
      q<HTMLButtonElement>('slack-sign-in-link-load')!.click();
    });
    await flush();
    expect(q('slack-sign-in-link-note')!.textContent).toContain('Loaded');
    act(() => q<HTMLButtonElement>('slack-sign-in-cancel')!.click());
    expect(onCancel).toHaveBeenCalled();
    act(() => fake.emit({ signInId: 's', state: 'verifying' }));
    expect(q('slack-sign-in-verifying')).not.toBeNull();
    act(() => fake.emit({ signInId: 's', state: 'reading-catalog' }));
    expect(q('slack-sign-in-catalog')!.textContent).toContain('No messages are imported yet');
    act(() => fake.emit({ signInId: 's', state: 'done', workspace: 'Acme', accountId: 'acc-1' }));
    // The picker opens when the user chooses it (show-import-progress D7).
    expect(onDone).not.toHaveBeenCalled();
    act(() => q<HTMLButtonElement>('slack-sign-in-choose')!.click());
    expect(onDone).toHaveBeenCalledWith('acc-1', 'Acme');
    expect(container!.innerHTML).not.toMatch(/xox[a-z]-/);
  });

  it('a pasted session token: password fields, sent once and emptied, refused locally when malformed; never shown back', async () => {
    const fake = fakeSignIn({ getSlackDevSession: async () => ({ available: false }) });
    const onStart = vi.fn();
    render(React.createElement(SlackSignInDialog, { onStart, onCancel: vi.fn(), onClose: vi.fn(), onDone: vi.fn() }));
    await flush();
    expect(q('slack-sign-in-session')!.textContent).toContain('Sign in with a session token');
    expect(q('slack-sign-in-session')!.textContent).toContain('does not sign it out');
    // No dev button without a session in .env.
    expect(q('slack-sign-in-dev-session')).toBeNull();
    const token = q<HTMLInputElement>('slack-sign-in-token')!,
      cookie = q<HTMLInputElement>('slack-sign-in-cookie')!;
    expect([token.type, cookie.type]).toEqual(['password', 'password']);
    const fill = (input: HTMLInputElement, value: string): void =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    // Malformed: refused here, nothing sent, the fields emptied anyway.
    fill(token, 'xoxb-EXAMPLE-bot-SECRET');
    fill(cookie, 'xoxd-SECRETCOOKIE');
    act(() => q<HTMLButtonElement>('slack-sign-in-session-submit')!.click());
    expect(onStart).not.toHaveBeenCalled();
    expect(q('slack-sign-in-session-note')!.textContent).toBe(SLACK_SIGN_IN_MESSAGES['session-invalid']);
    expect([token.value, cookie.value]).toEqual(['', '']);
    nextIds('paste-1');
    fill(token, 'xoxc-1111-2222-SECRETTOKEN');
    fill(cookie, 'd=xoxd-SECRETCOOKIE%2F; d-s=1');
    act(() => q<HTMLButtonElement>('slack-sign-in-session-submit')!.click());
    expect(onStart).toHaveBeenCalledWith('paste-1', {
      session: { token: 'xoxc-1111-2222-SECRETTOKEN', cookie: 'xoxd-SECRETCOOKIE%2F' },
    });
    expect(container!.textContent).toContain('Checking the session with Slack');
    act(() => fake.emit({ signInId: 'paste-1', state: 'verifying' }));
    act(() => fake.emit({ signInId: 'paste-1', state: 'failed', error: 'verify-failed' }));
    // The fields are back (to try again) and empty: nothing of the session stays in the dialog.
    expect(q<HTMLInputElement>('slack-sign-in-token')!.value).toBe('');
    expect(container!.innerHTML).not.toContain('SECRET');
  });

  it('in a dev build with a session in .env, a button signs in with it', async () => {
    fakeSignIn({ getSlackDevSession: async () => ({ available: true }) });
    const onStart = vi.fn();
    render(React.createElement(SlackSignInDialog, { onStart, onCancel: vi.fn(), onClose: vi.fn(), onDone: vi.fn() }));
    await flush();
    nextIds('dev-1');
    act(() => q<HTMLButtonElement>('slack-sign-in-dev-session')!.click());
    expect(q('slack-sign-in-dev-session')).toBeNull();
    expect(onStart).toHaveBeenCalledWith('dev-1', 'dev');
  });

  it('a wrong account on Sign in again names the expected workspace and user; Try again restarts', () => {
    const fake = fakeSignIn();
    const onStart = vi.fn();
    render(
      React.createElement(SlackSignInDialog, {
        workspace: 'Acme',
        user: 'U123',
        onStart,
        onCancel: vi.fn(),
        onClose: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    expect(container!.textContent).toContain('Sign in to Acme again');
    nextIds('s', 's2');
    act(() => q<HTMLButtonElement>('slack-sign-in-start')!.click());
    act(() => fake.emit({ signInId: 's', state: 'opened' }));
    act(() => fake.emit({ signInId: 's', state: 'failed', error: 'wrong-account' }));
    const error = q('slack-sign-in-error')!.textContent!;
    expect(error).toContain('different Slack account or workspace');
    expect(error).toContain('Expected: Acme, signed in as U123.');
    act(() => q<HTMLButtonElement>('slack-sign-in-retry')!.click());
    expect(onStart.mock.calls.map((c) => c[0])).toEqual(['s', 's2']);
    // A late failure of the first attempt is not this one's.
    act(() => fake.emit({ signInId: 's', state: 'failed', error: 'offline' }));
    expect(q('slack-sign-in-error')).toBeNull();
    // Main names whom it expected (the user's email); that wins over what the row knows.
    act(() => fake.emit({ signInId: 's2', state: 'opened' }));
    act(() =>
      fake.emit({
        signInId: 's2',
        state: 'failed',
        error: 'wrong-account',
        expected: { workspace: 'Acme Corp', user: 'ana@acme.com' },
      }),
    );
    expect(q('slack-sign-in-error')!.textContent).toContain('Expected: Acme Corp, signed in as ana@acme.com.');
    expect(slackUserOf('slack:T3QRFU42K:U0ABC')).toBe('U0ABC');
    expect(slackUserOf('whatsapp:+1')).toBeUndefined();
  });

  it('a cancelled sign-in says nothing was stored', () => {
    const fake = fakeSignIn();
    render(
      React.createElement(SlackSignInDialog, {
        onStart: vi.fn(),
        onCancel: vi.fn(),
        onClose: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    nextIds('s');
    act(() => q<HTMLButtonElement>('slack-sign-in-start')!.click());
    act(() => fake.emit({ signInId: 's', state: 'opened' }));
    act(() => fake.emit({ signInId: 's', state: 'cancelled' }));
    expect(q('slack-sign-in-cancelled')!.textContent).toContain('Nothing was stored');
  });

  it('follows only its own attempt: nothing before Continue, then only events carrying the id it gave main', () => {
    const fake = fakeSignIn();
    const onDone = vi.fn();
    render(React.createElement(SlackSignInDialog, { onStart: vi.fn(), onCancel: vi.fn(), onClose: vi.fn(), onDone }));
    // A late event of an earlier, cancelled attempt while the disclosure shows.
    act(() => fake.emit({ signInId: 'old', state: 'done', workspace: 'Other', accountId: 'acc-old' }));
    expect(q('slack-sign-in-start')).not.toBeNull();
    expect(onDone).not.toHaveBeenCalled();
    nextIds('new');
    act(() => q<HTMLButtonElement>('slack-sign-in-start')!.click());
    // The old attempt's end is not ours, even before this attempt's `opened`.
    act(() => fake.emit({ signInId: 'old', state: 'cancelled' }));
    expect(q('slack-sign-in-cancelled')).toBeNull();
    act(() => fake.emit({ signInId: 'new', state: 'opened' }));
    act(() => fake.emit({ signInId: 'old', state: 'done', workspace: 'Other', accountId: 'acc-old' }));
    expect(onDone).not.toHaveBeenCalled();
    expect(q('slack-sign-in-open')).not.toBeNull();
    act(() => fake.emit({ signInId: 'new', state: 'done', workspace: 'Acme', accountId: 'acc-new' }));
    act(() => q<HTMLButtonElement>('slack-sign-in-choose')!.click());
    expect(onDone).toHaveBeenCalledWith('acc-new', 'Acme');
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("shows main's immediate refusal, with this attempt's id, when another sign-in is already open", () => {
    const fake = fakeSignIn();
    render(
      React.createElement(SlackSignInDialog, {
        onStart: vi.fn(),
        onCancel: vi.fn(),
        onClose: vi.fn(),
        onDone: vi.fn(),
      }),
    );
    nextIds('x');
    act(() => q<HTMLButtonElement>('slack-sign-in-start')!.click());
    act(() => fake.emit({ signInId: 'x', state: 'failed', error: 'already-signing-in' }));
    expect(q('slack-sign-in-error')!.textContent).toBe('A Slack sign-in is already open.');
  });

  it("a sign-in main refuses before any event is this attempt's failure, never a dialog stuck opening", async () => {
    fakeSignIn();
    const onStart = vi.fn(async () => {
      throw new Error(
        "Error invoking remote method 'brief:connectConnector': disconnect-pending: Retry the unfinished disconnection in Settings first",
      );
    });
    render(React.createElement(SlackSignInDialog, { onStart, onCancel: vi.fn(), onClose: vi.fn(), onDone: vi.fn() }));
    await act(async () => {
      q<HTMLButtonElement>('slack-sign-in-start')!.click();
    });
    await flush();
    expect(q('slack-sign-in-error')!.textContent).toBe(SLACK_SIGN_IN_MESSAGES['cleanup-pending']);
    expect(q('slack-sign-in-retry')).not.toBeNull();
    onStart.mockImplementationOnce(async () => {
      throw new Error('boom');
    });
    await act(async () => {
      q<HTMLButtonElement>('slack-sign-in-retry')!.click();
    });
    await flush();
    expect(q('slack-sign-in-error')!.textContent).toBe('Brief could not start the Slack sign-in. Try again.');
  });

  it('keeps focus where the user is typing when Settings re-renders it with new callbacks', () => {
    const fake = fakeSignIn();
    const props = { onStart: vi.fn(), onCancel: vi.fn(), onClose: vi.fn(), onDone: vi.fn() };
    render(React.createElement(SlackSignInDialog, props));
    nextIds('s');
    act(() => q<HTMLButtonElement>('slack-sign-in-start')!.click());
    act(() => fake.emit({ signInId: 's', state: 'opened' }));
    q<HTMLInputElement>('slack-sign-in-link')!.focus();
    const onCancel = vi.fn();
    act(() => root!.render(React.createElement(SlackSignInDialog, { ...props, onCancel, onClose: vi.fn() })));
    expect(document.activeElement?.getAttribute('data-testid')).toBe('slack-sign-in-link');
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(props.onCancel).not.toHaveBeenCalled();
  });
});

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

describe('SlackSignInDialog: sign in with your browser (macOS)', () => {
  const props = (extra: Record<string, unknown> = {}) => ({
    onStart: vi.fn(),
    onCancel: vi.fn(),
    onClose: vi.fn(),
    onDone: vi.fn(),
    ...extra,
  });

  it('on macOS offers the browser first, and starts it as a browser sign-in', async () => {
    const signIn = fakeSignIn();
    nextIds('browser-attempt-1');
    const p = props({ platform: 'darwin' });
    render(React.createElement(SlackSignInDialog, p));
    expect(q('slack-sign-in-browser')!.textContent).toBe('Sign in with your browser');
    expect(q('slack-sign-in-browser')!.className).toContain('explainer-modal__primary');
    expect(q('slack-sign-in-start')!.textContent).toBe('Use Brief’s window');
    expect(q('slack-sign-in-start')!.className).toContain('explainer-modal__secondary');
    expect(q('slack-disclosure')!.textContent).toBe(SLACK_BROWSER_DISCLOSURE);
    expect(SLACK_BROWSER_DISCLOSURE).toMatch(/with your browser, in a window of its own, or with a session you copy/);
    act(() => q('slack-sign-in-browser')!.click());
    expect(p.onStart).toHaveBeenCalledWith('browser-attempt-1', 'browser');
    act(() => signIn.emit({ signInId: 'browser-attempt-1', state: 'opened' }));
    expect(q('slack-sign-in-browser-open')!.textContent).toBe('Finish signing in in the window macOS opened…');
    expect(q('slack-sign-in-link')).toBeNull();
    expect(q('slack-sign-in-cancel')).not.toBeNull();
  });

  it('a browser failure or cancel says so and keeps the other ways to sign in', () => {
    const signIn = fakeSignIn();
    nextIds('browser-attempt-1', 'browser-attempt-2');
    render(React.createElement(SlackSignInDialog, props({ platform: 'darwin' })));
    act(() => q('slack-sign-in-browser')!.click());
    act(() => signIn.emit({ signInId: 'browser-attempt-1', state: 'failed', error: 'browser-unavailable' }));
    expect(q('slack-sign-in-error')!.textContent).toBe(SLACK_SIGN_IN_MESSAGES['browser-unavailable']);
    expect(q('slack-sign-in-start')!.textContent).toBe('Use Brief’s window');
    expect(q('slack-sign-in-session')).not.toBeNull();
    act(() => q('slack-sign-in-browser')!.click());
    act(() => signIn.emit({ signInId: 'browser-attempt-2', state: 'cancelled' }));
    expect(q('slack-sign-in-cancelled')!.textContent).toBe('Sign-in cancelled. Nothing was stored.');
    expect(q('slack-sign-in-start')).not.toBeNull();
    expect(q('slack-sign-in-browser')).not.toBeNull();
  });

  it('on Windows the browser sign-in is not offered and the intro is unchanged', () => {
    fakeSignIn();
    render(React.createElement(SlackSignInDialog, props({ platform: 'win32' })));
    expect(q('slack-sign-in-browser')).toBeNull();
    expect(q('slack-disclosure')!.textContent).toBe(SLACK_DISCLOSURE);
    expect(SLACK_DISCLOSURE).not.toMatch(/with your browser/);
    expect(q('slack-sign-in-start')!.textContent).toBe('Continue to Slack');
    expect(q('slack-sign-in-start')!.className).toContain('explainer-modal__primary');
  });
});
