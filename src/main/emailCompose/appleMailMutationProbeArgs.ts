import { mailboxPathFromUrl } from '../../connectors/apple-mail/mail-automation';

export type AppleMailMutationProbeArgs =
  | { kind: 'create'; nativeAccountId: string; draftsMailboxId: string; from: string }
  | { kind: 'recover'; nativeAccountId: string; draftsMailboxId: string; manifestPath: string }
  | {
      kind: 'recover-retirement';
      nativeAccountId: string;
      draftsMailboxId: string;
      trashMailboxId: string;
      manifestPath: string;
    }
  | {
      kind: 'retire';
      nativeAccountId: string;
      draftsMailboxId: string;
      trashMailboxId: string;
      messageId: string;
      manifestPath: string;
    };

/** Strict opt-in grammar for manually supervised, no-recipient draft probes. */
export function parseAppleMailMutationProbeArgs(argv: readonly string[]): AppleMailMutationProbeArgs | null {
  const create = argv.includes('--create-owned-probe');
  const retire = argv.includes('--retire-owned-probe');
  const recover = argv.includes('--recover-owned-probe');
  const recoverRetirement = argv.includes('--recover-owned-retirement');
  if (!create && !retire && !recover && !recoverRetirement) return null;
  if (Number(create) + Number(retire) + Number(recover) + Number(recoverRetirement) !== 1)
    throw new Error('choose one owned probe action');
  const values = new Map<string, string | true>();
  const flags = new Set([
    '--draft-only',
    '--yes-real-account',
    '--create-owned-probe',
    '--retire-owned-probe',
    '--recover-owned-probe',
    '--recover-owned-retirement',
  ]);
  const options = new Set([
    '--provider',
    '--native-account-id',
    '--drafts-mailbox-url',
    '--trash-mailbox-url',
    '--message-id',
    '--manifest',
    '--from',
  ]);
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
  if (
    values.get('--provider') !== 'apple-mail' ||
    values.get('--draft-only') !== true ||
    values.get('--yes-real-account') !== true
  )
    throw new Error('guarded Apple Mail draft-only probe required');
  const nativeAccountId = values.get('--native-account-id');
  const draftsMailboxId = values.get('--drafts-mailbox-url');
  if (
    typeof nativeAccountId !== 'string' ||
    typeof draftsMailboxId !== 'string' ||
    !nativeAccountId ||
    nativeAccountId.length > 512
  )
    throw new Error('exact account and Drafts URL required');
  mailboxPathFromUrl(nativeAccountId, draftsMailboxId);
  if (create) {
    const from = values.get('--from');
    if (
      values.has('--trash-mailbox-url') ||
      values.has('--message-id') ||
      values.has('--manifest') ||
      typeof from !== 'string' ||
      !/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(from)
    )
      throw new Error('create requires only an exact account sender');
    return { kind: 'create', nativeAccountId, draftsMailboxId, from };
  }
  if (recover) {
    const manifestPath = values.get('--manifest');
    if (
      values.has('--from') ||
      values.has('--trash-mailbox-url') ||
      values.has('--message-id') ||
      typeof manifestPath !== 'string'
    )
      throw new Error('recovery requires only exact owned manifest');
    return { kind: 'recover', nativeAccountId, draftsMailboxId, manifestPath };
  }
  if (recoverRetirement) {
    const trashMailboxId = values.get('--trash-mailbox-url');
    const manifestPath = values.get('--manifest');
    if (
      values.has('--from') ||
      values.has('--message-id') ||
      typeof trashMailboxId !== 'string' ||
      typeof manifestPath !== 'string'
    )
      throw new Error('retirement recovery requires exact Trash and manifest');
    mailboxPathFromUrl(nativeAccountId, trashMailboxId);
    return { kind: 'recover-retirement', nativeAccountId, draftsMailboxId, trashMailboxId, manifestPath };
  }
  const trashMailboxId = values.get('--trash-mailbox-url');
  const messageId = values.get('--message-id');
  const manifestPath = values.get('--manifest');
  if (
    values.has('--from') ||
    typeof trashMailboxId !== 'string' ||
    typeof messageId !== 'string' ||
    typeof manifestPath !== 'string' ||
    !/^[1-9]\d{0,15}$/.test(messageId)
  )
    throw new Error('retire requires exact Trash URL, message ID and manifest');
  mailboxPathFromUrl(nativeAccountId, trashMailboxId);
  return { kind: 'retire', nativeAccountId, draftsMailboxId, trashMailboxId, messageId, manifestPath };
}
