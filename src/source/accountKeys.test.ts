import { describe, expect, it } from 'vitest';
import { microsoftAccountKey, microsoftAccountType, MICROSOFT_CONSUMER_TENANT } from './accountKeys';

describe('microsoftAccountKey', () => {
  it('keys a Microsoft account by tenant and lowercased address', () => {
    expect(microsoftAccountKey(' 11111111-1111-1111-1111-111111111111 ', ' Me@Contoso.com ')).toBe(
      '11111111-1111-1111-1111-111111111111:me@contoso.com',
    );
    expect(microsoftAccountKey(MICROSOFT_CONSUMER_TENANT, 'me@contoso.com')).not.toBe(
      microsoftAccountKey('11111111-1111-1111-1111-111111111111', 'me@contoso.com'),
    );
    expect(() => microsoftAccountKey('not-a-tenant', 'me@contoso.com')).toThrow('invalid-microsoft-account');
    expect(() => microsoftAccountKey('11111111-1111-1111-1111-111111111111', 'not-an-address')).toThrow(
      'invalid-microsoft-account',
    );
    expect(microsoftAccountKey('AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE', 'me@contoso.com')).toBe(
      'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee:me@contoso.com',
    );
    expect(microsoftAccountType(MICROSOFT_CONSUMER_TENANT)).toBe('personal');
    expect(microsoftAccountType('11111111-1111-1111-1111-111111111111')).toBe('work');
  });
});
