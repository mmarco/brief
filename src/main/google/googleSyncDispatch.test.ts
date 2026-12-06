import { it, expect, vi } from 'vitest';
import type { SourceAccount } from '../../db/source/sourceAccounts';
import { dispatchGoogleSync, type GoogleSyncDispatchPorts } from './googleSyncDispatch';

const account: SourceAccount = { id: 'a', source: 'gmail', account_key: 'me@example.test', label: null };
const tokens = {
  accessToken: 'a',
  refreshToken: 'r',
  expiresAtMs: 1_000_000,
  refreshTokenExpiresAtMs: null,
  scope: 'gmail.readonly',
};
const result = { batchesProcessed: 1, contentSeen: 0, contactsSeen: 0, durationMs: 1 };
function ports(): GoogleSyncDispatchPorts {
  return {
    credential: () => ({ credentials: { clientId: 'c', clientSecret: 's' }, tokens }),
    hasScope: () => true,
    backfill: vi.fn(async () => result),
    revoked: vi.fn(),
    gmailPaths: () => ({ gogBinaryPath: '/gog', gogHome: '/private' }),
    gmailWindowDays: () => 365,
    workDomains: () => [],
    fixture: () => false,
  };
}
it('reads the shared credential just before each source check and uses delta specs', async () => {
  const p = ports();
  let loads = 0;
  const signal = new AbortController().signal;
  p.credential = () => {
    loads++;
    return { credentials: { clientId: 'c', clientSecret: 's' }, tokens };
  };
  await dispatchGoogleSync('gmail', account, 7, p, signal);
  await dispatchGoogleSync('google-calendar', { ...account, source: 'google-calendar' }, 7, p, signal);
  await dispatchGoogleSync('google-contacts', { ...account, source: 'google-contacts' }, 7, p, signal);
  expect(loads).toBe(3);
  expect(vi.mocked(p.backfill).mock.calls.map(([spec]) => spec.kind)).toEqual([
    'gmail',
    'google-calendar',
    'google-contacts',
  ]);
  expect(vi.mocked(p.backfill).mock.calls[0]?.[0]).toMatchObject({
    kind: 'gmail',
    step: 'metadata',
    sourceAccount: { generation: 7 },
  });
  expect(vi.mocked(p.backfill).mock.calls[2]?.[0]).not.toHaveProperty('forceFull');
});
it('blocks only the missing-scope source and never sends its provider request', async () => {
  const p = ports();
  p.hasScope = (_tokens, source) => source !== 'google-contacts';
  const signal = new AbortController().signal;
  expect(
    await dispatchGoogleSync('google-contacts', { ...account, source: 'google-contacts' }, 1, p, signal),
  ).toMatchObject({ state: 'blocked', errorCode: 'google-contacts-scope-missing' });
  expect(p.backfill).not.toHaveBeenCalled();
  expect(await dispatchGoogleSync('gmail', account, 1, p, signal)).toMatchObject({ state: 'completed' });
});
it('revokes the shared credential once when a worker reports auth revocation', async () => {
  const p = ports();
  p.backfill = vi.fn(async () => {
    throw Object.assign(new Error('redacted'), { name: 'GmailAuthRevokedError' });
  });
  expect(await dispatchGoogleSync('gmail', account, 1, p, new AbortController().signal)).toMatchObject({
    state: 'blocked',
    reason: 'reconnect-required',
  });
  expect(p.revoked).toHaveBeenCalledOnce();
});
it('blocks without a stored credential and reports a budgeted slice as yielded', async () => {
  const p = ports();
  const signal = new AbortController().signal;
  p.credential = () => null;
  expect(await dispatchGoogleSync('gmail', account, 1, p, signal)).toEqual({
    state: 'blocked',
    reason: 'reconnect-required',
    errorCode: 'google-credential-missing',
  });
  expect(p.backfill).not.toHaveBeenCalled();
  const q = ports();
  const outcomes = [{ accountId: 'a', generation: 1, state: 'yielded' as const }];
  q.backfill = vi.fn(async () => ({ ...result, yielded: true, accountOutcomes: outcomes }));
  expect(await dispatchGoogleSync('google-calendar', { ...account, source: 'google-calendar' }, 1, q, signal)).toEqual({
    state: 'yielded',
    accountOutcomes: outcomes,
  });
});
it('rethrows every other worker failure for the scheduler to classify, without revoking', async () => {
  const p = ports();
  p.backfill = vi.fn(async () => {
    throw Object.assign(new Error('rate'), { name: 'GmailRateLimitError' });
  });
  await expect(dispatchGoogleSync('gmail', account, 1, p, new AbortController().signal)).rejects.toMatchObject({
    name: 'GmailRateLimitError',
  });
  expect(p.revoked).not.toHaveBeenCalled();
});
it('carries the Gmail fixture flag into a scheduled spec like the manual and boot specs', async () => {
  const p = ports();
  p.fixture = () => true;
  await dispatchGoogleSync('gmail', account, 1, p, new AbortController().signal);
  expect(vi.mocked(p.backfill).mock.calls[0]?.[0]).toMatchObject({ kind: 'gmail', fixture: true });
  const q = ports();
  await dispatchGoogleSync('gmail', account, 1, q, new AbortController().signal);
  expect(vi.mocked(q.backfill).mock.calls[0]?.[0]).toMatchObject({ kind: 'gmail', fixture: false });
});
