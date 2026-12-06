import { describe, expect, it } from 'vitest';
import { registered } from './testing/registered';
import { createMicrosoftIpc } from './microsoft';
import { IpcArgumentError } from './registry';

describe('microsoftApprovalLink', () => {
  const call = registered(
    createMicrosoftIpc({ approvalLink: (key, source) => `link:${key ?? 'organizations'}:${source}` }),
  );
  it('returns the link for an account, or for a blocked sign-in', async () => {
    expect(await call('microsoftApprovalLink', 'tenant:me@contoso.com', 'outlook-mail')).toBe(
      'link:tenant:me@contoso.com:outlook-mail',
    );
    expect(await call('microsoftApprovalLink', null, 'outlook-mail')).toBe('link:organizations:outlook-mail');
  });
  it('refuses any other source and an empty key', async () => {
    // The registry validates synchronously, so the refusal is a throw; the async wrapper makes it a rejection.
    await expect(async () => call('microsoftApprovalLink', 'k', 'gmail')).rejects.toThrow(IpcArgumentError);
    await expect(async () => call('microsoftApprovalLink', '', 'outlook-mail')).rejects.toThrow(IpcArgumentError);
    await expect(async () => call('microsoftApprovalLink', 'k'.repeat(513), 'outlook-mail')).rejects.toThrow(
      IpcArgumentError,
    );
  });
});
