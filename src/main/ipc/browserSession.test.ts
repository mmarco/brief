import { describe, expect, it } from 'vitest';
import type { BrowserSignInProgress } from '../../shared/web/browserSession';
import { BACKGROUND_READ_REQUEST_NAMES, EVENT_CHANNELS } from '../../shared/web/ipc/channels';
import { EVENTS, REQUESTS } from '../../shared/web/ipc/contract';
import { createSignInProgress } from '../browser-session/signInProgress';
import { createBrowserSessionIpc, type BrowserSessionIpcDeps } from './browserSession';

function ipc(signInProgress: BrowserSessionIpcDeps['signInProgress']) {
  return createBrowserSessionIpc({
    upgradeNotice: () => null,
    upgradeNoticeShown: () => undefined,
    repair: { candidates: () => ({ count: 0, candidates: [] }), start: async () => ({ kind: 'closed', progress: [] }) },
    signedInChoices: () => [],
    dismissSignedInChoice: () => undefined,
    checkAccount: async () => 'connected',
    signInProgress,
    cancelSignIn: () => false,
  });
}

// Value: protects=a window that opens during a sign-in reads its phase, and every window follows each phase
// (clarify-source-connection-settings D1); fails_when=the read or the event is missing from the contract, or the read
// gives another value than the owner holds; why_new=task 2.5; seam=the event goes to a recorded send, not to windows
describe('browserSignInProgress', () => {
  it('returns the current progress of every provider', () => {
    const progress = createSignInProgress({ send: () => undefined });
    const handlers = ipc(() => progress.current());
    const read = handlers.browserSignInProgress as () => readonly BrowserSignInProgress[];
    expect(read()).toEqual([]);
    progress.reporter({ provider: 'google', source: 'gmail', mode: 'connect', accountKey: null })('open');
    expect(read()).toEqual([
      { provider: 'google', source: 'gmail', mode: 'connect', accountKey: null, phase: 'open', results: null },
    ]);
  });

  it('is a main-state read of the contract that the background bridge can call', () => {
    expect(REQUESTS.browserSignInProgress.execution).toBe('main-state-read');
    expect(BACKGROUND_READ_REQUEST_NAMES).toContain('browserSignInProgress');
  });

  it('fires the event on each phase', () => {
    expect(EVENTS.onBrowserSignInProgress.channel).toBe(EVENT_CHANNELS.onBrowserSignInProgress);
    const sent: Array<[string, readonly BrowserSignInProgress[]]> = [];
    const progress = createSignInProgress({ send: (list) => void sent.push(['onBrowserSignInProgress', list]) });
    const report = progress.reporter({ provider: 'slack', source: 'slack', mode: 'connect', accountKey: null });
    report('opening');
    report('open');
    report('checking');
    report('done', { accountKey: 'T1', label: 'Acme', outcome: 'connected' });
    expect(sent.map(([event, list]) => [event, list[0]?.phase])).toEqual([
      ['onBrowserSignInProgress', 'opening'],
      ['onBrowserSignInProgress', 'open'],
      ['onBrowserSignInProgress', 'checking'],
      ['onBrowserSignInProgress', 'done'],
    ]);
  });
});
