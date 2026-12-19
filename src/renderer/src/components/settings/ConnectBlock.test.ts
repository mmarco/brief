// @vitest-environment jsdom
/**
 * The connect block (clarify-source-connection-settings D3, D6; SBA "One connect block…", "…shows each phase…" and
 * "…states the result…"): a title, 1 state line, 1 action and 4 steps that follow the phase that main reports.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BROWSER_DRIVE_DISCLOSURE,
  BROWSER_PROVIDERS,
  BROWSER_PROVIDER_WRITES,
  BROWSER_SESSION_EFFECT_TEXT,
  BROWSER_SOURCE_LIMITS,
  browserSignInFacts,
  browserSignInOutcomeText,
  type BrowserProvider,
  type BrowserSignInOutcome,
  type BrowserSignInProgress,
} from '../../../../shared/web/browserSession';
import { ConnectBlock, type ConnectBlockProps } from './ConnectBlock';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const progress = (
  provider: BrowserProvider,
  phase: BrowserSignInProgress['phase'],
  outcome?: BrowserSignInOutcome,
  label: string | null = null,
): BrowserSignInProgress => ({
  provider,
  source: provider === 'microsoft' ? 'outlook-mail' : provider === 'google' ? 'gmail' : provider,
  mode: 'connect',
  accountKey: null,
  phase,
  results: outcome ? [{ accountKey: null, label, outcome }] : null,
});

const render = (props: Partial<ConnectBlockProps> & Pick<ConnectBlockProps, 'provider'>) =>
  act(() =>
    root.render(
      React.createElement(ConnectBlock, {
        progress: null,
        onConnect: () => undefined,
        onCancel: () => undefined,
        onTryAgain: () => undefined,
        ...props,
      }),
    ),
  );
const block = () => host.querySelector<HTMLElement>('[data-testid^="connect-block-"]')!;
const title = () => block().querySelector('h3')?.textContent;
const stateLine = () => host.querySelector('[data-testid="connect-block-state"]');
const actions = () => [...host.querySelectorAll<HTMLButtonElement>('[data-testid="connect-block-action"]')];
const steps = () =>
  [...host.querySelectorAll('[data-testid="connect-block-steps"] li')].map((li) => [
    li.querySelector('[data-status]')?.textContent,
    li.getAttribute('data-state'),
  ]);

// Value: protects=the user sees what the sign-in does now, from the click on Connect to the check, in each provider's
// words (SBA "One connect block…" and "…shows each phase…"); fails_when=a phase marks the wrong step, offers the wrong
// action, or a text is not the shared one; why_new=task 3.1; seam=none
describe('ConnectBlock phases', () => {
  it('identifies the prompt for another account when one is already connected', () => {
    render({ provider: 'microsoft', additionalAccount: true });
    expect(stateLine()?.textContent).toBe('Connect another account.');
    expect(actions().map((button) => button.textContent)).toEqual(['Connect']);
    render({ provider: 'microsoft' });
    expect(stateLine()?.textContent).toBe('Not connected.');
  });

  it('shows the title, "Not connected", Connect and 4 steps not started with no progress', () => {
    const onConnect = vi.fn();
    render({ provider: 'microsoft', onConnect });
    expect(title()).toBe('Connect a Microsoft account');
    expect(stateLine()?.textContent).toBe('Not connected.');
    expect(stateLine()?.querySelector('[data-status]')?.getAttribute('data-status')).toBe('off');
    expect(actions().map((b) => b.textContent)).toEqual(['Connect']);
    act(() => actions()[0]!.click());
    expect(onConnect).toHaveBeenCalledOnce();
    expect(steps()).toEqual([
      ['Chrome opens', 'next'],
      ['You sign in', 'next'],
      ['You close the window', 'next'],
      ['Brief checks', 'next'],
    ]);
  });

  it('marks step 1 current and offers Cancel while Chrome opens', () => {
    const onCancel = vi.fn();
    render({ provider: 'microsoft', progress: progress('microsoft', 'opening'), onCancel });
    expect(stateLine()?.textContent).toBe('Launching browser… Imports pause until the window closes.');
    expect(stateLine()?.querySelector('[data-status]')?.getAttribute('data-status')).toBe('busy');
    expect(steps().map(([, state]) => state)).toEqual(['now', 'next', 'next', 'next']);
    expect(actions().map((b) => b.textContent)).toEqual(['Cancel']);
    act(() => actions()[0]!.click());
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('marks step 2 current, shows the provider’s instruction and offers Cancel while Chrome is open', () => {
    render({ provider: 'apple', progress: progress('apple', 'open') });
    expect(stateLine()?.textContent).toBe('Sign in to iCloud in Chrome, then close the window.');
    expect(stateLine()?.querySelector('[data-status]')?.getAttribute('data-status')).toBe('need');
    expect(steps()).toEqual([
      ['Chrome opens', 'done'],
      ['You sign in to iCloud', 'now'],
      ['You close the window', 'next'],
      ['Brief checks', 'next'],
    ]);
    expect(actions().map((b) => b.textContent)).toEqual(['Cancel']);
  });

  it('marks step 4 current and offers no action while Brief checks', () => {
    render({ provider: 'microsoft', progress: progress('microsoft', 'checking') });
    expect(stateLine()?.textContent).toBe('Checking which account is signed in.');
    expect(steps().map(([, state]) => state)).toEqual(['done', 'done', 'done', 'now']);
    expect(actions()).toEqual([]);
  });

  it('reads "You scan the code" for WhatsApp, and links a number', () => {
    render({ provider: 'whatsapp', progress: progress('whatsapp', 'open') });
    expect(title()).toBe('Link a WhatsApp number');
    expect(steps()[1]).toEqual(['You scan the code', 'now']);
    expect(stateLine()?.textContent).toBe(
      'Scan the code in Chrome with WhatsApp on your phone, then close the window.',
    );
    render({ provider: 'whatsapp' });
    expect(stateLine()?.textContent).toBe('Not linked. You need your phone with WhatsApp.');
    expect(actions().map((b) => b.textContent)).toEqual(['Link']);
  });

  // Value: protects=the action of the block has the size and the emphasis of the Subframe page "Microsoft · Sign-in
  // states" (task 9.1); fails_when=the action shrinks to the row size, or Cancel looks like Connect; why_new=task 9.1
  // visual review; seam=none
  it('draws the action at the page size: Primary for Connect and Try again, Secondary for Cancel', () => {
    const look = () => {
      const action = actions()[0]!;
      return [
        action.textContent,
        action.classList.contains('brief-ui-button--compact'),
        action.classList.contains('brief-ui-button--secondary'),
      ];
    };
    render({ provider: 'microsoft' });
    expect(look()).toEqual(['Connect', false, false]);
    render({ provider: 'microsoft', progress: progress('microsoft', 'done', 'nobody-signed-in') });
    expect(look()).toEqual(['Try again', false, false]);
    render({ provider: 'microsoft', progress: progress('microsoft', 'open') });
    expect(look()).toEqual(['Cancel', false, true]);
  });

  it('shows only the progress of its own provider', () => {
    render({ provider: 'google', progress: progress('microsoft', 'open') });
    expect(stateLine()?.textContent).toBe('Not connected. Connects Gmail, Calendar, Contacts and Drive.');
  });
});

// Value: protects=the user learns why a sign-in connected nothing, which step failed and whether to try again (SBA
// "…states the result…"); fails_when=a result shows no text, marks the wrong step, offers "Try again" for the limit,
// loses the list of signed-in accounts, or a connected result stays in the block; why_new=task 3.2; seam=none
describe('ConnectBlock results', () => {
  it('states why nobody was connected, marks "You sign in" as failed and offers "Try again"', () => {
    const onTryAgain = vi.fn();
    render({ provider: 'microsoft', progress: progress('microsoft', 'done', 'nobody-signed-in'), onTryAgain });
    expect(stateLine()?.textContent).toBe('Not connected. No Microsoft account was signed in when the window closed.');
    expect(stateLine()?.querySelector('[data-status]')?.getAttribute('data-status')).toBe('err');
    expect(steps().map(([, state]) => state)).toEqual(['done', 'failed', 'done', 'done']);
    expect(actions().map((b) => b.textContent)).toEqual(['Try again']);
    act(() => actions()[0]!.click());
    expect(onTryAgain).toHaveBeenCalledOnce();
  });

  it('offers "Try again" only after a failure that the user can repair', () => {
    const offered = (['nobody-signed-in', 'wrong-account', 'busy', 'timeout', 'failed'] as const).map((outcome) => {
      render({ provider: 'google', progress: progress('google', 'done', outcome) });
      return actions().map((b) => b.textContent);
    });
    expect(offered).toEqual([['Try again'], ['Try again'], ['Try again'], ['Try again'], ['Try again']]);
  });

  // Value: protects=the block never loses its action after a result that "Try again" cannot repair (review F1);
  // fails_when=the result line stays with no Connect until the next sign-in; why_new=CSCS review F1; seam=none
  it('keeps Connect under a failed result that offers no "Try again", unless the limit is really reached', () => {
    for (const outcome of ['limit', 'already-connected', 'browser-missing'] as const) {
      render({ provider: 'apple', progress: progress('apple', 'done', outcome, 'ada@icloud.com') });
      expect(stateLine()?.textContent, outcome).toBe(
        browserSignInOutcomeText(outcome, 'apple', { label: 'ada@icloud.com' }),
      );
      expect(
        actions().map((b) => b.textContent),
        outcome,
      ).toEqual(['Connect']);
    }
    render({ provider: 'whatsapp', progress: progress('whatsapp', 'done', 'browser-missing') });
    expect(actions().map((b) => b.textContent)).toEqual(['Link']);
    render({
      provider: 'apple',
      progress: progress('apple', 'done', 'limit', 'ada@icloud.com'),
      limitReached: { label: 'ada@icloud.com' },
    });
    expect(actions()).toEqual([]);
    // Several signed-in accounts: the list is the action while it shows; Connect returns once it is dismissed.
    render({ provider: 'google', progress: progress('google', 'done', 'several-signed-in') });
    expect(actions().map((b) => b.textContent)).toEqual(['Connect']);
    render({
      provider: 'google',
      progress: progress('google', 'done', 'several-signed-in'),
      chooser: { choice: null, onConnect: () => undefined, onDismiss: () => undefined },
    });
    expect(actions().map((b) => b.textContent)).toEqual(['Connect']);
  });

  it('names the connected account for the limit, and marks step 1 failed with the steps after it not reached', () => {
    render({ provider: 'apple', progress: progress('apple', 'done', 'limit', 'ada@icloud.com') });
    expect(stateLine()?.textContent).toBe(
      'Not connected. ada@icloud.com is connected, and Brief can connect no other Apple Account.',
    );
    expect(steps().map(([, state]) => state)).toEqual(['failed', 'next', 'next', 'next']);
  });

  // Value: protects=the limit line is true for a held account in any state (review F7); fails_when=the line says "Not
  // connected" while the account is held; why_new=CSCS review F7; seam=none
  it('keeps the occupied account available from the compact limit summary', () => {
    render({ provider: 'apple', compact: true, limitReached: { label: 'rowan@icloud.example' } });
    const details = host.querySelector('details');
    expect(details?.querySelector('summary')?.textContent).toBe('Connection limit reached');
    expect(details?.textContent).toContain('rowan@icloud.example');
  });

  it('states the limit before a sign-in and offers no Connect', () => {
    render({ provider: 'whatsapp', limitReached: { label: '+1 555 0100' } });
    expect(stateLine()?.textContent).toBe('Brief can link only 1 WhatsApp number. +1 555 0100 is in use.');
    expect(stateLine()?.querySelector('[data-status]')?.getAttribute('data-status')).toBe('off');
    expect(actions()).toEqual([]);
    render({ provider: 'apple', limitReached: { label: 'rowan@icloud.example' } });
    expect(stateLine()?.textContent).toBe('Brief can connect only 1 Apple Account. rowan@icloud.example is in use.');
    expect(actions()).toEqual([]);
  });

  it('renders the existing list to choose from when several accounts are signed in', () => {
    const onChoose = vi.fn();
    render({
      provider: 'google',
      progress: progress('google', 'done', 'several-signed-in'),
      chooser: {
        choice: { provider: 'google', source: 'gmail', accounts: [{ accountKey: 'ada@example.com', label: 'Ada' }] },
        onConnect: onChoose,
        onDismiss: () => undefined,
      },
    });
    expect(steps().map(([, state]) => state)).toEqual(['done', 'done', 'done', 'failed']);
    expect(actions()).toEqual([]);
    const chooser = block().querySelector('[data-testid="signed-in-choice-google"]');
    expect(chooser).not.toBeNull();
    act(() =>
      chooser!.querySelector<HTMLButtonElement>('[data-testid="signed-in-choice-connect-ada@example.com"]')!.click(),
    );
    expect(onChoose).toHaveBeenCalledWith('gmail', ['ada@example.com']);
  });

  it('returns to its first state after a sign-in that connected or a cancel', () => {
    for (const outcome of ['connected', 'cancelled'] as const) {
      render({ provider: 'slack', progress: progress('slack', 'done', outcome, 'Team') });
      expect(stateLine()?.textContent).toBe('Not connected.');
      expect(actions().map((b) => b.textContent)).toEqual(['Connect']);
      expect(steps().map(([, state]) => state)).toEqual(['next', 'next', 'next', 'next']);
    }
  });

  it('marks the step of each failed result that main names', () => {
    const failed = (
      ['busy', 'browser-missing', 'already-connected', 'wrong-account', 'timeout', 'failed'] as const
    ).map((outcome) => {
      render({ provider: 'microsoft', progress: progress('microsoft', 'done', outcome) });
      return steps().findIndex(([, state]) => state === 'failed') + 1;
    });
    expect(failed).toEqual([1, 1, 2, 2, 3, 4]);
  });
});

// Value: protects=a repair session does not take over the connect blocks of its providers (review F5); fails_when=the
// block offers a Cancel that cancels nothing, or states the result of the repair; why_new=CSCS review F5; seam=none
describe('ConnectBlock during a repair session', () => {
  const repair = (phase: BrowserSignInProgress['phase'], outcome?: BrowserSignInOutcome): BrowserSignInProgress => ({
    ...progress('google', phase, outcome),
    mode: 'repair',
  });

  it('shows the phase of a repair with no action, and returns to its first state after it', () => {
    render({ provider: 'google', progress: repair('open') });
    expect(stateLine()?.textContent).toBe('Sign in to Google in Chrome, then close the window.');
    expect(steps().map(([, state]) => state)).toEqual(['done', 'now', 'next', 'next']);
    expect(actions()).toEqual([]);
    render({ provider: 'google', progress: repair('opening') });
    expect(actions()).toEqual([]);
    render({ provider: 'google', progress: repair('done', 'nobody-signed-in') });
    expect(stateLine()?.textContent).toBe('Not connected. Connects Gmail, Calendar, Contacts and Drive.');
    expect(actions().map((b) => b.textContent)).toEqual(['Connect']);
    expect(steps().map(([, state]) => state)).toEqual(['next', 'next', 'next', 'next']);
  });
});

// Value: protects=a screen reader reads the state of each step (review F9); fails_when=the state is only the
// aria-hidden square; why_new=CSCS review F9; seam=none
describe('ConnectBlock steps for a screen reader', () => {
  const hidden = () =>
    [...host.querySelectorAll('[data-testid="connect-block-steps"] li')].map((li) => [
      li.querySelector('.brief-visually-hidden')?.textContent ?? null,
      li.getAttribute('aria-current'),
    ]);

  it('names the state of each step in text, and marks the current step', () => {
    render({ provider: 'microsoft', progress: progress('microsoft', 'open') });
    expect(hidden()).toEqual([
      [', done', null],
      [', current', 'step'],
      [', not started', null],
      [', not started', null],
    ]);
    render({ provider: 'microsoft', progress: progress('microsoft', 'done', 'timeout') });
    expect(hidden().map(([text]) => text)).toEqual([', done', ', done', ', failed', ', done']);
  });
});

// Value: protects=the facts of a sign-in stay 1 keyboard action away, the Drive disclosure stays visible before a
// Google sign-in, and the first import window sits beside the block (D6, SBA "One connect block…"); fails_when=the
// page prints the facts, the action has no name or no keyboard path, the Drive disclosure hides, or the window control
// sends the wrong days; why_new=task 3.3; seam=none
describe('ConnectBlock rows', () => {
  const whatToKnow = () =>
    [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'What to know') ?? null;

  it('keeps the facts out of the page until "What to know" is used, and opens them by keyboard', async () => {
    render({ provider: 'apple' });
    const facts = [...browserSignInFacts('apple'), BROWSER_PROVIDER_WRITES.apple, ...BROWSER_SOURCE_LIMITS.apple];
    for (const fact of facts) expect(document.body.textContent).not.toContain(fact);
    expect(host.textContent).toContain('Sign-in alerts, passkeys, terms and limits');
    const trigger = whatToKnow()!;
    expect(trigger.tagName).toBe('BUTTON');
    expect(trigger.tabIndex).toBe(0);
    trigger.focus();
    expect(document.activeElement).toBe(trigger);
    // A focused native button turns Enter and Space into a click.
    await act(async () => trigger.click());
    const panel = document.body.querySelector('[role="dialog"]');
    expect(panel?.getAttribute('aria-label')).toBe('Sign-in alerts, passkeys, terms and limits');
    expect([...panel!.querySelectorAll('li')].map((li) => li.textContent)).toEqual(facts);
    await act(async () => {
      document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });

  it('adds the read and presence effect to the facts of Slack and WhatsApp', async () => {
    render({ provider: 'slack' });
    await act(async () => whatToKnow()!.click());
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain(BROWSER_SESSION_EFFECT_TEXT.slack);
  });

  it('shows the Drive disclosure in the Google block at once, and in no other block', () => {
    render({ provider: 'google' });
    expect(block().textContent).toContain(BROWSER_DRIVE_DISCLOSURE);
    for (const provider of BROWSER_PROVIDERS.filter((each) => each !== 'google')) {
      render({ provider });
      expect(host.textContent).not.toContain(BROWSER_DRIVE_DISCLOSURE);
    }
  });

  it('shows the first import window only for a source that takes one, and sends the chosen days', () => {
    render({ provider: 'microsoft' });
    expect(host.textContent).not.toContain('First import reaches back');
    const onChange = vi.fn();
    render({ provider: 'google', importWindow: { value: 365, onChange } });
    const group = host.querySelector('[role="group"][aria-label="First import reaches back"]')!;
    expect([...group.querySelectorAll('button')].map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([
      ['3 mo', 'false'],
      ['6 mo', 'false'],
      ['12 mo', 'true'],
      ['24 mo', 'false'],
    ]);
    act(() => group.querySelectorAll('button')[1]!.click());
    expect(onChange).toHaveBeenCalledWith(180);
  });
});
