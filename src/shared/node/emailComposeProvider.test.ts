import { describe, expect, it } from 'vitest';
import { validateProviderBinding, type ProviderDraftBinding } from './emailComposeProvider';

const gmail: ProviderDraftBinding = {
  provider: 'gmail',
  accountId: 'account-a',
  generation: 3,
  draftId: 'draft-1',
  messageId: 'message-2',
};

describe('provider draft binding authorization', () => {
  it('refuses a different provider before a native operation can use its IDs', () => {
    expect(validateProviderBinding({ provider: 'apple-mail', accountId: 'account-a', generation: 3 }, gmail)).toEqual({
      ok: false,
      code: 'provider-mismatch',
    });
  });

  it('refuses cross-account and stale-generation bindings', () => {
    expect(validateProviderBinding({ provider: 'gmail', accountId: 'account-b', generation: 3 }, gmail)).toEqual({
      ok: false,
      code: 'account-mismatch',
    });
    expect(validateProviderBinding({ provider: 'gmail', accountId: 'account-a', generation: 4 }, gmail)).toEqual({
      ok: false,
      code: 'generation-mismatch',
    });
  });

  it('accepts only the exact current provider/account/generation tuple', () => {
    expect(validateProviderBinding({ provider: 'gmail', accountId: 'account-a', generation: 3 }, gmail)).toEqual({
      ok: true,
    });
  });
});
