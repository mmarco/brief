import { describe, expect, it } from 'vitest';
import { parseAppleMailMutationProbeArgs } from './appleMailMutationProbeArgs';

const base = [
  '--provider',
  'apple-mail',
  '--draft-only',
  '--yes-real-account',
  '--native-account-id',
  'A',
  '--drafts-mailbox-url',
  'imap://A/Drafts',
];

describe('guarded Apple Mail mutation probes', () => {
  it('accepts only zero-recipient owned create inputs', () => {
    expect(parseAppleMailMutationProbeArgs([...base, '--create-owned-probe', '--from', 'me@example.test'])).toEqual({
      kind: 'create',
      nativeAccountId: 'A',
      draftsMailboxId: 'imap://A/Drafts',
      from: 'me@example.test',
    });
    expect(() =>
      parseAppleMailMutationProbeArgs([
        ...base,
        '--create-owned-probe',
        '--from',
        'me@example.test',
        '--to',
        'someone@example.test',
      ]),
    ).toThrow(/unexpected/);
    expect(() =>
      parseAppleMailMutationProbeArgs([...base, '--create-owned-probe', '--from', 'me@example.test', '--send']),
    ).toThrow(/unexpected/);
  });

  it('requires exact owned draft and recoverable Trash destination for retirement', () => {
    expect(
      parseAppleMailMutationProbeArgs([
        ...base,
        '--retire-owned-probe',
        '--trash-mailbox-url',
        'imap://A/Deleted%20Messages',
        '--message-id',
        '921',
        '--manifest',
        '/tmp/owned.json',
      ]),
    ).toEqual({
      kind: 'retire',
      nativeAccountId: 'A',
      draftsMailboxId: 'imap://A/Drafts',
      trashMailboxId: 'imap://A/Deleted%20Messages',
      messageId: '921',
      manifestPath: '/tmp/owned.json',
    });
    expect(() =>
      parseAppleMailMutationProbeArgs([
        ...base,
        '--retire-owned-probe',
        '--trash-mailbox-url',
        'imap://B/Trash',
        '--message-id',
        '921',
        '--manifest',
        '/tmp/owned.json',
      ]),
    ).toThrow(/account/);
    expect(() =>
      parseAppleMailMutationProbeArgs([
        ...base,
        '--retire-owned-probe',
        '--trash-mailbox-url',
        'imap://A/Trash',
        '--message-id',
        '921',
      ]),
    ).toThrow(/manifest/);
  });

  it('accepts manifest-bound read-only recovery without any mutation options', () => {
    expect(
      parseAppleMailMutationProbeArgs([...base, '--recover-owned-probe', '--manifest', '/tmp/owned.json']),
    ).toEqual({
      kind: 'recover',
      nativeAccountId: 'A',
      draftsMailboxId: 'imap://A/Drafts',
      manifestPath: '/tmp/owned.json',
    });
    expect(() =>
      parseAppleMailMutationProbeArgs([
        ...base,
        '--recover-owned-probe',
        '--manifest',
        '/tmp/owned.json',
        '--message-id',
        '921',
      ]),
    ).toThrow(/recovery/);
  });
});
describe('owned retirement recovery arguments', () => {
  it('accepts only an exact read-only account and Trash binding', () => {
    const args = [
      ...base,
      '--trash-mailbox-url',
      'imap://A/Deleted%20Messages',
      '--recover-owned-retirement',
      '--manifest',
      '/tmp/manifest.json',
    ];
    expect(parseAppleMailMutationProbeArgs(args)).toEqual({
      kind: 'recover-retirement',
      nativeAccountId: 'A',
      draftsMailboxId: 'imap://A/Drafts',
      trashMailboxId: 'imap://A/Deleted%20Messages',
      manifestPath: '/tmp/manifest.json',
    });
    expect(() => parseAppleMailMutationProbeArgs([...args, '--message-id', '960'])).toThrow();
  });
});
