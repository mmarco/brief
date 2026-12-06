import { expect, it } from 'vitest';
import { microsoftMailWriteView } from './microsoftMailWrite';

it('keeps write permission presentation independent from the read import state', () => {
  const account = {
    id: 'held',
    state: 'connected' as const,
    microsoft: { accountType: 'work' as const, tenantDomain: 'contoso.test' },
  };
  expect(microsoftMailWriteView(account)).toMatchObject({ state: 'not-enabled', action: 'enable' });
  expect(
    microsoftMailWriteView({ ...account, microsoft: { ...account.microsoft, mailWrite: 'admin-approval-needed' } }),
  ).toMatchObject({ state: 'admin-approval-needed', action: 'copy-approval' });
  expect(
    microsoftMailWriteView({ ...account, microsoft: { ...account.microsoft, mailWrite: 'granted' } }),
  ).toMatchObject({ state: 'granted', action: null });
  expect(account.state).toBe('connected');
});
it('offers no new sending action for a removing, retained or unimported account', () => {
  expect(microsoftMailWriteView({ id: 'held', state: 'cleanup-pending' })).toBeNull();
  expect(microsoftMailWriteView({ id: 'held', state: 'disconnected-retained' })).toBeNull();
  expect(microsoftMailWriteView({ id: '', state: 'scope-missing' })).toBeNull();
});
