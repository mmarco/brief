import { afterEach, expect, it, vi } from 'vitest';
import type { AccountModeView } from '../../../shared/web/accountMode';
import { setBriefForTests } from './brief';
import { chooseAccountGroupKind, chooseObsidianVaultKind, resetAccountModeForTests } from './accountMode';

afterEach(() => {
  setBriefForTests(null);
  resetAccountModeForTests();
});

it('serializes overlapping saves for one account identity', async () => {
  const saved: AccountModeView = { mode: 'all', kinds: [] };
  let finishFirst!: (value: AccountModeView) => void;
  const setAccountGroupKind = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<AccountModeView>((resolve) => {
          finishFirst = resolve;
        }),
    )
    .mockResolvedValue(saved);
  setBriefForTests({ setAccountGroupKind });

  const first = chooseAccountGroupKind('google', 'key:first@example.com', 'work');
  const second = chooseAccountGroupKind('google', 'key:first@example.com', 'personal');
  await Promise.resolve();
  expect(setAccountGroupKind).toHaveBeenCalledTimes(1);
  finishFirst(saved);
  await Promise.all([first, second]);
  expect(setAccountGroupKind.mock.calls).toEqual([
    ['google', 'key:first@example.com', 'work'],
    ['google', 'key:first@example.com', 'personal'],
  ]);
});

it('serializes vault context saves and reads the committed kind', async () => {
  const saved: AccountModeView = { mode: 'all', kinds: [{ accountId: 'vault-a', kind: 'work', chosen: true }] };
  let finishFirst!: () => void;
  const setObsidianVaultContext = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishFirst = resolve;
        }),
    )
    .mockResolvedValue(undefined);
  const accountMode = vi.fn(async () => saved);
  setBriefForTests({ setObsidianVaultContext, accountMode });
  const first = chooseObsidianVaultKind('key:obsidian:/vault', 'vault-a', 'work');
  const second = chooseObsidianVaultKind('key:obsidian:/vault', 'vault-a', 'both');
  await Promise.resolve();
  expect(setObsidianVaultContext).toHaveBeenCalledTimes(1);
  finishFirst();
  await Promise.all([first, second]);
  expect(setObsidianVaultContext.mock.calls).toEqual([
    ['vault-a', 'work'],
    ['vault-a', 'ambiguous'],
  ]);
  expect(accountMode).toHaveBeenCalledTimes(2);
});
