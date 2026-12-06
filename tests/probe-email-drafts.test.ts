import { describe, expect, it } from 'vitest';
import { parseAppleMailProbeArgs } from '../src/main/emailCompose/appleMailProbeArgs';

describe('draft-only Apple Mail probe CLI', () => {
  it('requires every explicit real-account guard', () => {
    expect(() => parseAppleMailProbeArgs(['--provider', 'apple-mail', '--draft-only'])).toThrow(/yes-real-account/);
  });

  it('emits only a read-only account crosswalk command', () => {
    const parsed = parseAppleMailProbeArgs([
      '--provider',
      'apple-mail',
      '--draft-only',
      '--yes-real-account',
      '--native-account-id',
      'A-123',
    ]);
    expect(parsed.command).toEqual({
      kind: 'probe-crosswalk',
      account: {
        accountId: 'A-123',
        nativeAccountId: 'A-123',
        storeEpoch: 'probe-only',
      },
    });
  });

  it('rejects unknown flags and control characters', () => {
    expect(() =>
      parseAppleMailProbeArgs([
        '--provider',
        'apple-mail',
        '--draft-only',
        '--yes-real-account',
        '--native-account-id',
        'A\n123',
      ]),
    ).toThrow();
    expect(() =>
      parseAppleMailProbeArgs([
        '--provider',
        'apple-mail',
        '--draft-only',
        '--yes-real-account',
        '--native-account-id',
        'A',
        '--send',
      ]),
    ).toThrow();
  });

  it('can discover only Envelope Index account authorities before a Mail probe', () => {
    expect(
      parseAppleMailProbeArgs(['--provider', 'apple-mail', '--draft-only', '--yes-real-account', '--list-accounts']),
    ).toEqual({ command: null, listAccounts: true, draftIdCrosswalk: false });
  });

  it('builds only an exact read-only message identity probe', () => {
    const parsed = parseAppleMailProbeArgs([
      '--provider',
      'apple-mail',
      '--draft-only',
      '--yes-real-account',
      '--native-account-id',
      'A',
      '--mailbox-url',
      'imap://A/Drafts',
      '--message-id',
      '123',
    ]);
    expect(parsed.command).toEqual({
      kind: 'probe-message',
      account: {
        accountId: 'A',
        nativeAccountId: 'A',
        storeEpoch: 'probe-only',
      },
      mailboxId: 'imap://A/Drafts',
      messageId: '123',
    });
  });

  it('allows bounded Drafts identity crosswalk without accepting message mutation options', () => {
    const parsed = parseAppleMailProbeArgs([
      '--provider',
      'apple-mail',
      '--draft-only',
      '--yes-real-account',
      '--native-account-id',
      'A',
      '--draft-id-crosswalk',
    ]);
    expect(parsed.draftIdCrosswalk).toBe(true);
    expect(parsed.command?.kind).toBe('probe-crosswalk');
    expect(() =>
      parseAppleMailProbeArgs([
        '--provider',
        'apple-mail',
        '--draft-only',
        '--yes-real-account',
        '--native-account-id',
        'A',
        '--draft-id-crosswalk',
        '--message-id',
        '12',
      ]),
    ).toThrow();
  });
});
