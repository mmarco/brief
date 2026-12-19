import { describe, expect, it } from 'vitest';
import type { BrowserSignInProgress } from '../../shared/web/browserSession';
import { createSignInProgress } from './signInProgress';

function setup() {
  const sent: Array<readonly BrowserSignInProgress[]> = [];
  const progress = createSignInProgress({ send: (list) => void sent.push(list) });
  return { progress, sent };
}

const google = { provider: 'google', source: 'gmail', mode: 'connect', accountKey: null } as const;
const slack = { provider: 'slack', source: 'slack', mode: 'connect', accountKey: null } as const;

// Value: protects=every window shows the same phase of a sign-in, and its result stays until the next sign-in
// (clarify-source-connection-settings D1); fails_when=phases pile up, a result is lost, or 2 providers mix;
// why_new=task 2.4; seam=none
describe('createSignInProgress', () => {
  it('rejects a late cancel without stopping the next visible attempt', () => {
    const { progress } = setup();
    const first = progress.begin();
    first.finish();
    const next = progress.begin();
    expect(progress.cancel(first.id)).toBe(false);
    expect(next.signal.aborted).toBe(false);
    expect(progress.cancel(next.id)).toBe(true);
    expect(next.signal.aborted).toBe(true);
    expect(progress.cancel(next.id)).toBe(false);
  });

  it('replaces each phase with the next, and notifies at each phase', () => {
    const { progress, sent } = setup();
    const report = progress.reporter(google);
    report('opening');
    expect(progress.current()).toEqual([{ ...google, phase: 'opening', results: null }]);
    report('open');
    report('checking');
    expect(progress.current()).toEqual([{ ...google, phase: 'checking', results: null }]);
    expect(sent.map((list) => list.map((each) => each.phase))).toEqual([['opening'], ['open'], ['checking']]);
  });

  it('keeps the result of done until the next sign-in of that provider starts', () => {
    const { progress } = setup();
    const report = progress.reporter(google);
    report('opening');
    report('done', { accountKey: null, label: null, outcome: 'nobody-signed-in' });
    expect(progress.current()).toEqual([
      { ...google, phase: 'done', results: [{ accountKey: null, label: null, outcome: 'nobody-signed-in' }] },
    ]);
    progress.reporter({ ...google, mode: 'reconnect', accountKey: 'ada@example.com' })('opening');
    expect(progress.current()).toEqual([
      { ...google, mode: 'reconnect', accountKey: 'ada@example.com', phase: 'opening', results: null },
    ]);
  });

  it('keeps 1 result for each account of a repair session', () => {
    const { progress } = setup();
    const results = [
      { accountKey: 'ada@example.com', label: 'ada@example.com', outcome: 'connected' as const },
      { accountKey: 'bob@example.com', label: 'bob@example.com', outcome: 'nobody-signed-in' as const },
    ];
    progress.report(
      { provider: 'google', source: 'gmail', mode: 'repair', accountKey: null, phase: 'done', results },
      progress.owner(),
    );
    expect(progress.current()[0]?.results).toEqual(results);
  });

  // Value: protects=a second sign-in that gets `busy` does not hide the phase of the sign-in that runs (review F6);
  // fails_when=the busy result of the second sign-in replaces the running progress; why_new=CSCS review F6; seam=none
  it('keeps the running sign-in when a second sign-in of the provider reports opening and a busy result', () => {
    const { progress, sent } = setup();
    const first = progress.reporter(google);
    first('opening');
    first('open');
    const second = progress.reporter({ ...google, mode: 'reconnect', accountKey: 'ada@example.com' });
    second('opening');
    second('done', { accountKey: 'ada@example.com', label: null, outcome: 'busy' });
    expect(progress.current()).toEqual([{ ...google, phase: 'open', results: null }]);
    expect(sent).toHaveLength(2);
    first('checking');
    first('done', { accountKey: 'bob@example.com', label: 'bob@example.com', outcome: 'connected' });
    expect(progress.current()[0]?.results).toEqual([
      { accountKey: 'bob@example.com', label: 'bob@example.com', outcome: 'connected' },
    ]);
  });

  it('shows a busy result when no other sign-in of the provider runs', () => {
    const { progress } = setup();
    progress.reporter(google)('done', { accountKey: null, label: null, outcome: 'nobody-signed-in' });
    const second = progress.reporter(google);
    second('opening');
    second('done', { accountKey: null, label: null, outcome: 'busy' });
    expect(progress.current()[0]?.results).toEqual([{ accountKey: null, label: null, outcome: 'busy' }]);
  });

  it('keeps a running sign-in when a repair session reports, and keeps a running repair when a sign-in reports', () => {
    const { progress } = setup();
    const first = progress.reporter(google);
    first('open');
    const repair = progress.owner();
    const base = { provider: 'google', source: 'gmail', mode: 'repair', accountKey: null } as const;
    progress.report({ ...base, phase: 'opening', results: null }, repair);
    progress.report({ ...base, phase: 'done', results: [{ accountKey: null, label: null, outcome: 'busy' }] }, repair);
    expect(progress.current()).toEqual([{ ...google, phase: 'open', results: null }]);
    first('done', { accountKey: null, label: null, outcome: 'cancelled' });
    const again = progress.owner();
    progress.report({ ...base, phase: 'open', results: null }, again);
    const late = progress.reporter(google);
    late('opening');
    late('done', { accountKey: null, label: null, outcome: 'busy' });
    expect(progress.current()).toEqual([{ ...base, phase: 'open', results: null }]);
  });

  it('forgets the result of a provider at clear, and notifies', () => {
    const { progress, sent } = setup();
    progress.reporter(google)('done', { accountKey: null, label: null, outcome: 'cancelled' });
    progress.clear('google');
    expect(progress.current()).toEqual([]);
    expect(sent.at(-1)).toEqual([]);
    progress.clear('google');
    expect(sent).toHaveLength(2);
  });

  it('keeps the progress of 2 providers apart', () => {
    const { progress } = setup();
    progress.reporter(google)('open');
    progress.reporter(slack)('done', { accountKey: 'T1', label: 'Acme', outcome: 'connected' });
    progress.clear('slack');
    expect(progress.current()).toEqual([{ ...google, phase: 'open', results: null }]);
  });

  it('gives done a failed result when the reporter gives none', () => {
    const { progress } = setup();
    progress.reporter(google)('done');
    expect(progress.current()[0]?.results).toEqual([{ accountKey: null, label: null, outcome: 'failed' }]);
  });
});
