import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MailAutomationCommand } from '../../connectors/apple-mail/mail-automation';
import { loadNativeMailQaAuthorization, matchesNativeQaRecipient } from './appleMailQa';

const nativeAccountId = '22222222-AAAA-4BBB-8CCC-222222222222';
const from = 'qa-sender@example.com';
const sendTo = 'qa-recipient@example.invalid';
const owned: string[] = [];
const currentUid = process.getuid?.() ?? 0;

function profile(): string {
  const path = mkdtempSync(join(realpathSync(tmpdir()), 'brief-native-mail-compose-qa-'));
  owned.push(path);
  return path;
}

function manifest(profileRoot: string, changes: Record<string, unknown> = {}): string {
  const path = join(profileRoot, 'native-compose-qa.json');
  writeFileSync(
    path,
    JSON.stringify({
      kind: 'brief-owned-native-mail-compose-qa',
      profileRoot,
      nativeAccountId,
      from,
      sendTo,
      ...changes,
    }),
    { mode: 0o600 },
  );
  return path;
}

const qaEnv = (path: string) => ({
  NODE_ENV: 'development',
  BRIEF_APPLE_MAIL_COMPOSE_QA_MANIFEST: path,
  BRIEF_APPLE_MAIL_QA_RECIPIENT: sendTo,
});
const load = (profileRoot: string, path: string, options: { uid?: number; tmpRoot?: string } = {}) =>
  loadNativeMailQaAuthorization({ profileRoot, env: qaEnv(path), ...options });

afterEach(() => {
  for (const path of owned.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe('independent native QA destination', () => {
  const recipient = 'qa-recipient@example.invalid';
  it('accepts the single configured mailbox only', () => {
    expect(matchesNativeQaRecipient(recipient, recipient)).toBe(true);
    expect(matchesNativeQaRecipient(recipient, 'other@example.invalid')).toBe(false);
    expect(matchesNativeQaRecipient(undefined, recipient)).toBe(false);
  });
  it.each([
    '',
    'missing-domain',
    'qa..test@example.invalid',
    'a@-bad.invalid',
    'a@example.invalid,b@example.invalid',
    'a@example.invalid\n',
  ])('rejects malformed configuration', (invalid) => {
    expect(matchesNativeQaRecipient(invalid, invalid)).toBe(false);
  });
});

describe.runIf(process.platform === 'darwin')('native Apple Mail QA authorization', () => {
  it('accepts a development manifest bound to the exact owned temp profile and pinned identity', async () => {
    const profileRoot = profile();
    const authorization = await load(profileRoot, manifest(profileRoot));

    expect(authorization).not.toBeNull();
    expect(authorization?.permitsAccount(nativeAccountId, from)).toBe(true);
    expect(authorization?.permitsAccount(nativeAccountId.toLowerCase(), from)).toBe(false);
    expect(authorization?.permitsAccount(nativeAccountId, 'another@example.com')).toBe(false);
  });

  it('refuses production, other profiles, nested profiles and malformed manifest locations', async () => {
    const profileRoot = profile();
    const path = manifest(profileRoot);
    expect(
      await loadNativeMailQaAuthorization({ profileRoot, env: { ...qaEnv(path), NODE_ENV: 'production' } }),
    ).toBeNull();
    expect(await loadNativeMailQaAuthorization({ profileRoot, env: { NODE_ENV: 'development' } })).toBeNull();
    expect(await load(profile(), path)).toBeNull();
    expect(
      await loadNativeMailQaAuthorization({
        profileRoot,
        env: { NODE_ENV: 'development', BRIEF_APPLE_MAIL_COMPOSE_QA_MANIFEST: path },
      }),
    ).toBeNull();
    expect(await load(profileRoot, join(profileRoot, 'other.json'))).toBeNull();
    const nested = join(profileRoot, 'nested');
    const nestedPath = mkdtempSync(`${nested}-`);
    expect(await load(nestedPath, manifest(nestedPath))).toBeNull();
  });

  it('refuses symlinks, wrong owners or modes, oversized files and untrusted manifest fields', async () => {
    const profileRoot = profile();
    const path = manifest(profileRoot);
    expect(await load(profileRoot, path, { uid: currentUid + 1 })).toBeNull();
    chmodSync(path, 0o644);
    expect(await load(profileRoot, path)).toBeNull();
    chmodSync(path, 0o600);
    writeFileSync(path, ' '.repeat(8193), { mode: 0o600 });
    expect(await load(profileRoot, path)).toBeNull();
    manifest(profileRoot, { sendTo: 'other@example.com' });
    expect(await load(profileRoot, path)).toBeNull();
    manifest(profileRoot, { nativeAccountId: 'not-a-uuid' });
    expect(await load(profileRoot, path)).toBeNull();
    manifest(profileRoot, { from: 'QA-SENDER@example.com' });
    expect(await load(profileRoot, path)).toBeNull();
    manifest(profileRoot, { extra: 'ignored?' });
    expect(await load(profileRoot, path)).toBeNull();
    const other = profile();
    const target = manifest(other);
    rmSync(path);
    symlinkSync(target, path);
    expect(await load(profileRoot, path)).toBeNull();
    const linkedProfile = join(realpathSync(tmpdir()), `brief-native-mail-compose-qa-${randomUUID()}`);
    owned.push(linkedProfile);
    symlinkSync(other, linkedProfile);
    expect(await load(linkedProfile, join(linkedProfile, 'native-compose-qa.json'))).toBeNull();
  });

  it('allows dispatch only to the single authorized recipient with no copied recipients', async () => {
    const profileRoot = profile();
    const authorization = await load(profileRoot, manifest(profileRoot));
    expect(authorization).not.toBeNull();
    const dispatch: Extract<MailAutomationCommand, { kind: 'dispatch' }> = {
      kind: 'dispatch',
      account: { accountId: 'local', nativeAccountId, storeEpoch: 'epoch' },
      operationId: 'op',
      messageId: 'message',
      mailboxId: 'mailbox',
      expected: { from, to: [sendTo], cc: [], bcc: [], subject: 'QA subject' },
    };
    expect(authorization?.permitsDispatch(dispatch)).toBe(true);
    expect(
      authorization?.permitsDispatch({
        ...dispatch,
        expected: { ...dispatch.expected, to: ['other@example.invalid'] },
      }),
    ).toBe(false);
    expect(
      authorization?.permitsDispatch({ ...dispatch, expected: { ...dispatch.expected, to: [sendTo, sendTo] } }),
    ).toBe(false);
    expect(authorization?.permitsDispatch({ ...dispatch, expected: { ...dispatch.expected, cc: [sendTo] } })).toBe(
      false,
    );
    expect(authorization?.permitsDispatch({ ...dispatch, expected: { ...dispatch.expected, bcc: [sendTo] } })).toBe(
      false,
    );
    expect(
      authorization?.permitsDispatch({ ...dispatch, expected: { ...dispatch.expected, from: 'other@example.com' } }),
    ).toBe(false);
    expect(
      authorization?.permitsDispatch({ ...dispatch, account: { ...dispatch.account, nativeAccountId: 'another' } }),
    ).toBe(false);
    expect(authorization?.permitsDispatch({ ...dispatch, kind: 'read' } as MailAutomationCommand)).toBe(false);
  });
});

it.runIf(process.platform === 'win32')(
  'never grants Apple Mail automation from an owned QA manifest on Windows',
  async () => {
    const root = profile();
    expect(await load(root, manifest(root))).toBeNull();
  },
);
