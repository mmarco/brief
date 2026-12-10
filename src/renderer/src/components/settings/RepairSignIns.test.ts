// @vitest-environment jsdom
/**
 * Repair sign-ins (add-browser-session-sources D17, clarify-source-connection-settings task 6.2): one action with the
 * count of the accounts that need sign-in, "What to know" of their providers once before the browser opens, the phase
 * of the session once, and 1 outcome line for each account.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  browserConnectStateLine,
  browserRepairStateLine,
  browserSignInOutcomeText,
  type BrowserProvider,
  type BrowserRepairCandidate,
  type BrowserSignInProgress,
  type BrowserSignInResultEntry,
} from '../../../../shared/web/browserSession';
import { RepairSignIns, useRepairSignIns, type RepairSignInsProps } from './RepairSignIns';
import { setBriefForTests } from '../../lib/brief.js';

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

const candidate = (provider: BrowserRepairCandidate['account']['provider'], key: string): BrowserRepairCandidate => ({
  account: { provider, accountKey: key },
  label: key,
  state: 'sign-in-needed',
});
const ada = candidate('google', 'ada@example.com');
const carol = candidate('google', 'carol@example.com');
const team = { ...candidate('slack', 'slack:T0001:U0001'), label: 'Team', state: 'sign-in-again' as const };

/** The sign-in progress that main reports to 1 provider of a repair session. */
const repair = (
  provider: BrowserProvider,
  phase: BrowserSignInProgress['phase'],
  results: BrowserSignInResultEntry[] | null = null,
): BrowserSignInProgress => ({ provider, source: provider, mode: 'repair', accountKey: null, phase, results });

const render = (props: Partial<RepairSignInsProps>) =>
  act(() =>
    root.render(
      React.createElement(RepairSignIns, { candidates: [], progress: null, onStart: () => undefined, ...props }),
    ),
  );
const button = (name: string) =>
  [...host.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(name)) ?? null;
const all = (testId: string) => [...host.querySelectorAll(`[data-testid="${testId}"]`)];

it('offers nothing while no account needs sign-in', () => {
  render({});
  expect(host.textContent).toBe('');
});

it('offers 1 action with the count, then "What to know" of each provider once before the browser opens', () => {
  // Spec: scenarios "Repair is offered with a count" and "One tab for each account".
  const onStart = vi.fn();
  render({ candidates: [ada, carol, team], onStart });
  expect(button('Repair sign-ins')?.textContent).toBe('Repair sign-ins (3)');
  act(() => button('Repair sign-ins')!.click());
  expect(onStart).not.toHaveBeenCalled();
  expect(all('connect-block-facts')).toHaveLength(2);
  // Each provider's "What to know" has its own name (review F10).
  expect(all('connect-block-what-to-know').map((each) => each.getAttribute('aria-label'))).toEqual([
    'What to know about Google',
    'What to know about Slack',
  ]);
  act(() => button('Continue')!.click());
  expect(onStart).toHaveBeenCalledOnce();
});

// Value: protects=settings-brand-accounts "The connect block shows each phase of a sign-in" in the session that repairs
// sign-ins; fails_when=the phase shows once for each provider or account, or comes from a flag and not from main;
// why_new=clarify-source-connection-settings task 6.2; seam=the sign-in progress prop
it('shows the phase of the session once, also for 2 providers', () => {
  render({ candidates: [ada, team], running: true, signIns: [repair('google', 'open'), repair('slack', 'open')] });
  expect(all('repair-sign-ins-state').map((each) => each.textContent)).toEqual([
    browserRepairStateLine(['google', 'slack'], 'open'),
  ]);
  expect(all('repair-sign-ins-steps')).toHaveLength(1);
  expect(button('Repair sign-ins')).toBeNull();
  // A session of 1 provider uses that provider's own words.
  render({ candidates: [ada], running: true, signIns: [repair('google', 'checking')] });
  expect(all('repair-sign-ins-state').map((each) => each.textContent)).toEqual([
    browserConnectStateLine('google', 'checking'),
  ]);
  // A sign-in that is not a repair is not this session's.
  render({ candidates: [ada], signIns: [{ ...repair('google', 'open'), mode: 'connect' }] });
  expect(all('repair-sign-ins-state')).toEqual([]);
});

// Value: protects=settings-brand-accounts "The connect block states the result of a sign-in" for each account of a
// repair session; fails_when=an account has no line, 2 lines, or a text other than the outcome text;
// why_new=clarify-source-connection-settings task 6.2; seam=the sign-in progress prop
it('shows 1 outcome line for each account of the session, and no phase after the result', () => {
  // Spec: scenarios "Partial repair", "Wrong account in one tab" and "Two WhatsApp numbers need sign-in".
  const number = candidate('whatsapp', 'whatsapp:+15550002');
  render({
    candidates: [carol, team, number],
    progress: [],
    signIns: [
      repair('google', 'done', [
        { accountKey: ada.account.accountKey, label: 'ada@example.com', outcome: 'connected' },
        { accountKey: carol.account.accountKey, label: 'carol@example.com', outcome: 'wrong-account' },
      ]),
      repair('slack', 'done', [{ accountKey: team.account.accountKey, label: 'Team', outcome: 'nobody-signed-in' }]),
      repair('whatsapp', 'done', [{ accountKey: number.account.accountKey, label: '+15550001', outcome: 'limit' }]),
    ],
  });
  const rows = all('repair-progress')
    .flatMap((list) => [...list.querySelectorAll('li')])
    .map((li) => li.textContent);
  expect(rows).toEqual([
    `ada@example.com · ${browserSignInOutcomeText('connected', 'google')}`,
    `carol@example.com · ${browserSignInOutcomeText('wrong-account', 'google')}`,
    `Team · ${browserSignInOutcomeText('nobody-signed-in', 'slack')}`,
    `whatsapp:+15550002 · ${browserSignInOutcomeText('limit', 'whatsapp', { label: '+15550001' })}`,
  ]);
  expect(all('repair-sign-ins-state')).toEqual([]);
  expect(button('Repair sign-ins')?.textContent).toBe('Repair sign-ins (3)');
});

// Value: protects=an outcome line never shows an account key (review N3); fails_when=a line starts with the raw key;
// why_new=CSCS review N3; seam=the sign-in progress prop
it('names an outcome line by the label, else by the provider, never by the account key', () => {
  render({
    candidates: [],
    signIns: [repair('slack', 'done', [{ accountKey: 'slack:T9:U9', label: null, outcome: 'timeout' }])],
  });
  expect(host.querySelector('[data-testid="repair-progress"] li')?.textContent).toBe(
    `Slack · ${browserSignInOutcomeText('timeout', 'slack')}`,
  );
});

it('says that Chrome is necessary when the repair could not open it', () => {
  // Spec: scenario "Chrome is not available for a repair".
  render({
    candidates: [ada],
    signIns: [
      repair('google', 'done', [{ accountKey: ada.account.accountKey, label: null, outcome: 'browser-missing' }]),
    ],
  });
  expect(host.querySelector('[data-testid="repair-progress"]')?.textContent).toContain(
    browserSignInOutcomeText('browser-missing', 'google'),
  );
  expect(button('Repair sign-ins')?.textContent).toBe('Repair sign-ins (1)');
});

// Value: protects=the outcomes of an earlier repair do not show on a later visit, and the outcomes of a repair that ran
// during the visit do (review F2); fails_when=Repair sign-ins lists old outcomes; why_new=CSCS review F2;
// seam=brief() bridge
it('lists the outcomes only of a repair that ran while the surface was mounted', async () => {
  let emit: ((list: readonly BrowserSignInProgress[]) => void) | undefined;
  const old = repair('google', 'done', [{ accountKey: ada.account.accountKey, label: null, outcome: 'timeout' }]);
  setBriefForTests({
    browserRepairCandidates: async () => ({ count: 1, candidates: [ada] }),
    browserSignInProgress: async () => [old],
    onBrowserSignInProgress: (cb: (list: readonly BrowserSignInProgress[]) => void) => ((emit = cb), () => undefined),
  });
  function Live(): JSX.Element | null {
    return React.createElement(RepairSignIns, useRepairSignIns());
  }
  await act(async () => root.render(React.createElement(Live)));
  expect(host.querySelector('[data-testid="repair-progress"]')).toBeNull();
  await act(async () => {
    emit?.([repair('google', 'opening')]);
    emit?.([repair('google', 'done', [{ accountKey: ada.account.accountKey, label: null, outcome: 'timeout' }])]);
  });
  expect(host.querySelector('[data-testid="repair-progress"]')?.textContent).toContain(
    browserSignInOutcomeText('timeout', 'google'),
  );
  setBriefForTests(null);
});
