import type { MailAutomationCommand } from '../../connectors/apple-mail/mail-automation';
import { devSwitchesCompiled } from '../devSwitches';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';

const KIND = 'brief-owned-native-mail-compose-qa';
const FILE = 'native-compose-qa.json';
const PROFILE_PREFIX = 'brief-native-mail-compose-qa-';
const MAX_BYTES = 8192;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ADDRESS = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;

type Manifest = {
  kind: typeof KIND;
  profileRoot: string;
  nativeAccountId: string;
  from: string;
  sendTo: string;
};

export interface NativeMailQaAuthorization {
  permitsAccount(nativeAccountId: string, from: string): boolean;
  permitsDispatch(command: MailAutomationCommand): boolean;
}

export interface NativeMailQaOptions {
  profileRoot: string;
  env?: NodeJS.ProcessEnv;
  tmpRoot?: string;
  uid?: number;
}

// A QA recipient is one canonical mailbox, without display names or recipient lists.
export function matchesNativeQaRecipient(expected: string | undefined, requested: unknown): boolean {
  if (!expected || expected !== requested || expected.length > 254 || expected.trim() !== expected) return false;
  const parts = expected.split('@');
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  return Boolean(
    local &&
    domain &&
    local.length <= 64 &&
    /^[a-z0-9_%+-]+(?:\.[a-z0-9_%+-]+)*$/.test(local) &&
    domain.includes('.') &&
    domain.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) &&
    /\.[a-z]{2,}$/.test(domain),
  );
}

const isManifest = (value: unknown, expected: string | undefined): value is Manifest => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  if (
    Object.keys(row).sort().join(',') !== 'from,kind,nativeAccountId,profileRoot,sendTo' ||
    row.kind !== KIND ||
    typeof row.profileRoot !== 'string' ||
    typeof row.nativeAccountId !== 'string' ||
    typeof row.from !== 'string' ||
    !matchesNativeQaRecipient(expected, row.sendTo)
  )
    return false;
  return UUID.test(row.nativeAccountId) && row.from.length <= 254 && ADDRESS.test(row.from);
};

/** The QA flag is an owned-profile capability, never a request to create or send mail. */
export async function loadNativeMailQaAuthorization(
  options: NativeMailQaOptions,
): Promise<NativeMailQaAuthorization | null> {
  const env = options.env ?? process.env;
  const path = env.BRIEF_APPLE_MAIL_COMPOSE_QA_MANIFEST;
  if (!devSwitchesCompiled() || env.NODE_ENV !== 'development' || typeof path !== 'string' || !isAbsolute(path))
    return null;
  const profileRoot = options.profileRoot;
  if (!isAbsolute(profileRoot) || path !== join(profileRoot, FILE)) return null;
  const uid = options.uid ?? process.getuid?.();
  if (!Number.isInteger(uid) || uid === undefined || uid < 0) return null;

  try {
    const temporaryRoot = await realpath(options.tmpRoot ?? tmpdir());
    if (dirname(profileRoot) !== temporaryRoot || !basename(profileRoot).startsWith(PROFILE_PREFIX)) return null;
    if (basename(profileRoot).length <= PROFILE_PREFIX.length) return null;
    const profile = await lstat(profileRoot);
    if (!profile.isDirectory() || profile.isSymbolicLink() || profile.uid !== uid || (profile.mode & 0o077) !== 0)
      return null;
    if ((await realpath(profileRoot)) !== profileRoot) return null;

    const file = await lstat(path);
    if (
      !file.isFile() ||
      file.isSymbolicLink() ||
      file.uid !== uid ||
      (file.mode & 0o777) !== 0o600 ||
      file.size > MAX_BYTES
    )
      return null;
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    let input: string;
    try {
      const opened = await handle.stat();
      if (
        !opened.isFile() ||
        opened.uid !== uid ||
        opened.ino !== file.ino ||
        opened.dev !== file.dev ||
        (opened.mode & 0o777) !== 0o600 ||
        opened.size > MAX_BYTES
      )
        return null;
      const bytes = Buffer.alloc(MAX_BYTES + 1);
      let count = 0;
      while (count < bytes.length) {
        const { bytesRead } = await handle.read(bytes, count, bytes.length - count, count);
        if (bytesRead === 0) break;
        count += bytesRead;
      }
      if (count > MAX_BYTES) return null;
      input = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, count));
    } finally {
      await handle.close();
    }

    const manifest: unknown = JSON.parse(input);
    if (!isManifest(manifest, env.BRIEF_APPLE_MAIL_QA_RECIPIENT) || manifest.profileRoot !== profileRoot) return null;
    const { nativeAccountId, from } = manifest;
    const permitsAccount = (account: string, address: string): boolean =>
      account === nativeAccountId && address === from;
    return {
      permitsAccount,
      permitsDispatch(command): boolean {
        if (command.kind !== 'dispatch' || !permitsAccount(command.account.nativeAccountId, command.expected.from))
          return false;
        const { to, cc, bcc } = command.expected;
        return (
          Array.isArray(to) &&
          to.length === 1 &&
          to[0] === manifest.sendTo &&
          Array.isArray(cc) &&
          cc.length === 0 &&
          Array.isArray(bcc) &&
          bcc.length === 0
        );
      },
    };
  } catch {
    // Invalid authorization is indistinguishable from absence and never logs private paths or identities.
    return null;
  }
}
