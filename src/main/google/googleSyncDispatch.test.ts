import { it, expect, vi } from 'vitest';
import type { SourceAccount } from '../../db/source/sourceAccounts';
import { dispatchGoogleSync, type GoogleSyncDispatchPorts } from './googleSyncDispatch';

const account: SourceAccount = { id: 'a', source: 'gmail', account_key: 'me@example.test', label: null };
const browser = {
  endpoint: 'ws://x',
  account: { provider: 'google' as const, accountKey: 'me@example.test' },
  origins: { signIn: 'http://s', app: {}, siteDataDomains: [] },
};
const result = { batchesProcessed: 1, contentSeen: 0, contactsSeen: 0, durationMs: 1 };
function ports(): GoogleSyncDispatchPorts {
  return {
    backfill: vi.fn(async () => result),
    gmailWindowDays: () => 365,
    workDomains: () => [],
    browser: vi.fn(async () => browser),
  };
}
it("reads the account's browser session just before each source check and uses delta specs", async () => {
  const p = ports();
  const signal = new AbortController().signal;
  await dispatchGoogleSync('gmail', account, 7, p, signal);
  await dispatchGoogleSync('google-calendar', { ...account, source: 'google-calendar' }, 7, p, signal);
  await dispatchGoogleSync('google-contacts', { ...account, source: 'google-contacts' }, 7, p, signal);
  await dispatchGoogleSync('google-drive', { ...account, source: 'google-drive' }, 7, p, signal);
  expect(p.browser).toHaveBeenCalledTimes(4);
  const specs = vi.mocked(p.backfill).mock.calls.map(([spec]) => spec as unknown as Record<string, unknown>);
  expect(specs.map((spec) => spec.kind)).toEqual(['gmail', 'google-calendar', 'google-contacts', 'google-drive']);
  expect(specs[0]).toMatchObject({
    kind: 'gmail',
    step: 'metadata',
    browser,
    backfillDays: 365,
    sourceAccount: { generation: 7 },
  });
  expect(specs[2]).not.toHaveProperty('forceFull');
  for (const spec of specs) {
    expect(spec.browser).toBe(browser);
    expect(spec.tokens).toBeUndefined();
  }
});
it('waits without a provider request while the session needs sign-in or Chrome is unavailable', async () => {
  const p = ports();
  const signal = new AbortController().signal;
  p.browser = vi.fn(async () => ({ blocked: 'reconnect-required' as const }));
  expect(await dispatchGoogleSync('gmail', account, 1, p, signal)).toEqual({
    state: 'blocked',
    reason: 'reconnect-required',
    errorCode: 'sign-in-needed',
  });
  p.browser = vi.fn(async () => ({ blocked: 'unavailable' as const }));
  expect(await dispatchGoogleSync('google-drive', { ...account, source: 'google-drive' }, 1, p, signal)).toEqual({
    state: 'blocked',
    reason: 'unavailable',
    errorCode: 'browser-unavailable',
  });
  expect(p.backfill).not.toHaveBeenCalled();
});
it('reports a budgeted slice as yielded', async () => {
  const p = ports();
  const outcomes = [{ accountId: 'a', generation: 1, state: 'yielded' as const }];
  p.backfill = vi.fn(async () => ({ ...result, yielded: true, accountOutcomes: outcomes }));
  expect(
    await dispatchGoogleSync(
      'google-calendar',
      { ...account, source: 'google-calendar' },
      1,
      p,
      new AbortController().signal,
    ),
  ).toEqual({ state: 'yielded', accountOutcomes: outcomes });
});
it('rethrows every worker failure for the scheduler to classify', async () => {
  const p = ports();
  p.backfill = vi.fn(async () => {
    throw Object.assign(new Error('rate'), { name: 'GmailRateLimitError' });
  });
  await expect(dispatchGoogleSync('gmail', account, 1, p, new AbortController().signal)).rejects.toMatchObject({
    name: 'GmailRateLimitError',
  });
});
