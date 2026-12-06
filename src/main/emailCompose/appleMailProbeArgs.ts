import type { MailAutomationCommand } from '../../connectors/apple-mail/mail-automation';

export function parseAppleMailProbeArgs(argv: readonly string[]): {
  command: Extract<MailAutomationCommand, { kind: 'probe-crosswalk' | 'probe-message' }> | null;
  listAccounts: boolean;
  draftIdCrosswalk: boolean;
} {
  const values = new Map<string, string | true>();
  const flags = new Set(['--draft-only', '--yes-real-account', '--list-accounts', '--draft-id-crosswalk']);
  const options = new Set(['--provider', '--native-account-id', '--mailbox-url', '--message-id']);
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i]!;
    if (values.has(key)) throw new Error(`duplicate option: ${key}`);
    if (flags.has(key)) values.set(key, true);
    else if (options.has(key)) {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw new Error(`missing value: ${key}`);
      values.set(key, value);
    } else throw new Error(`unexpected option: ${key}`);
  }
  if (values.get('--provider') !== 'apple-mail') throw new Error('--provider apple-mail required');
  if (values.get('--draft-only') !== true) throw new Error('--draft-only required');
  if (values.get('--yes-real-account') !== true) throw new Error('--yes-real-account required');
  if (values.get('--list-accounts') === true) {
    if (
      values.has('--native-account-id') ||
      values.has('--mailbox-url') ||
      values.has('--message-id') ||
      values.has('--draft-id-crosswalk')
    )
      throw new Error('choose --list-accounts or an exact native identity');
    return { command: null, listAccounts: true, draftIdCrosswalk: false };
  }
  const nativeAccountId = values.get('--native-account-id');
  if (
    typeof nativeAccountId !== 'string' ||
    !nativeAccountId ||
    nativeAccountId.length > 512 ||
    /[\u0000-\u001f]/.test(nativeAccountId)
  )
    throw new Error('valid --native-account-id required');
  const mailboxId = values.get('--mailbox-url');
  const messageId = values.get('--message-id');
  const draftIdCrosswalk = values.get('--draft-id-crosswalk') === true;
  if (draftIdCrosswalk) {
    if (mailboxId !== undefined || messageId !== undefined) throw new Error('crosswalk takes no message options');
    return {
      listAccounts: false,
      draftIdCrosswalk: true,
      command: {
        kind: 'probe-crosswalk',
        account: { accountId: nativeAccountId, nativeAccountId, storeEpoch: 'probe-only' },
      },
    };
  }
  if (mailboxId !== undefined || messageId !== undefined) {
    if (typeof mailboxId !== 'string' || typeof messageId !== 'string' || !/^[1-9]\d{0,15}$/.test(messageId))
      throw new Error('exact --mailbox-url and --message-id required');
    return {
      listAccounts: false,
      draftIdCrosswalk: false,
      command: {
        kind: 'probe-message',
        account: { accountId: nativeAccountId, nativeAccountId, storeEpoch: 'probe-only' },
        mailboxId,
        messageId,
      },
    };
  }
  return {
    listAccounts: false,
    draftIdCrosswalk: false,
    command: {
      kind: 'probe-crosswalk',
      account: {
        accountId: nativeAccountId,
        nativeAccountId,
        storeEpoch: 'probe-only',
      },
    },
  };
}
