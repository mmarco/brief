import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { open, type Db } from '../../db/index';
import {
  microsoftConsent,
  setMicrosoftConsent,
  upsertMicrosoftAccount,
  type MicrosoftAccount,
} from '../../db/microsoft/microsoftAccounts';
import { MicrosoftAccountMismatchError, MicrosoftConnection, type MicrosoftSignIn } from './microsoftConnection';
import { MicrosoftAuthError, type MicrosoftAuthPort, type MicrosoftTokenResult } from './authPort';
import { createMailWriteConsent } from './mailWriteConsent';

const tenant = '11111111-1111-1111-1111-111111111111';
let db: Db, directory: string, connection: MicrosoftConnection, account: MicrosoftAccount;
let manager: ReturnType<typeof createMailWriteConsent>;
let calls: { kind: string; scopes: readonly string[]; hint?: string | undefined }[];
let refused: string | null, wrongAccount: boolean, omitWrite: boolean;
let release: (() => void) | null, wait: Promise<void> | null;
let generation: number;
function result(scopes: readonly string[]): MicrosoftTokenResult {
  const address = wrongAccount ? 'other@contoso.test' : 'me@contoso.test';
  return {
    accessToken: address,
    expiresAtMs: 1_000_000,
    tenantId: tenant,
    username: address,
    homeAccountId: address,
    scopes: scopes.filter((s) => !omitWrite || !s.endsWith('/Mail.Send')),
  };
}
const auth: MicrosoftAuthPort = {
  async interactive(input) {
    calls.push({ kind: 'interactive', scopes: input.scopes, hint: input.loginHint });
    if (wait) await wait;
    if (refused) throw new MicrosoftAuthError(refused);
    return { result: result(input.scopes), cache: `cache:${wrongAccount ? 'other' : 'me'}` };
  },
  async silent(input) {
    calls.push({ kind: 'silent', scopes: input.scopes });
    if (wait) await wait;
    if (refused) throw new MicrosoftAuthError(refused);
    return { result: result(input.scopes), cache: input.cache };
  },
};
beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'brief-mail-write-'));
  db = open(':memory:');
  calls = [];
  refused = null;
  wrongAccount = false;
  omitWrite = false;
  release = null;
  wait = null;
  generation = 1;
  connection = new MicrosoftConnection({
    stateDir: () => directory,
    cipher: () => ({ encrypt: async (s) => Buffer.from(s), decrypt: async (b) => b.toString() }),
    auth: () => auth,
    me: async (token) => ({ id: 'me', userPrincipalName: token, mail: token, proxyAddresses: [`SMTP:${token}`] }),
    log: () => {},
  });
  const commit = (signIn: MicrosoftSignIn) => upsertMicrosoftAccount(db, signIn.account, signIn.addresses, 1);
  account = (await connection.addAccount(new AbortController().signal, () => true, commit)).account;
  await connection.ensureScope(account, 'outlook-mail', new AbortController().signal, () => true, commit);
  setMicrosoftConsent(db, account.key, 'outlook-mail', 'granted', 1);
  manager = createMailWriteConsent({
    db: () => db,
    connection: () => connection,
    clientId: () => 'test-client',
    now: () => 2,
    accountGeneration: () => generation,
  });
});
afterEach(() => {
  release?.();
  db.close();
  rmSync(directory, { recursive: true, force: true });
});
it('keeps normal connect read-only and requests writes only on explicit enable for the held account', async () => {
  expect(calls.flatMap((c) => c.scopes)).not.toContain('https://graph.microsoft.com/Mail.Send');
  expect(calls.at(-1)?.scopes).toContain('https://graph.microsoft.com/Mail.Read');
  expect(manager.mailWriteStatus(account.key)).toBe('not-enabled');
  expect(await manager.ensureMailWrite(account.key)).toEqual({ allowed: true });
  expect(calls.at(-1)).toMatchObject({ kind: 'interactive', hint: account.address });
  expect(calls.at(-1)?.scopes).toContain('https://graph.microsoft.com/Mail.ReadWrite');
  expect(calls.at(-1)?.scopes).toContain('https://graph.microsoft.com/Mail.Send');
  expect(manager.mailWriteStatus(account.key)).toBe('granted');
  expect(microsoftConsent(db, account.key, 'outlook-mail')).toBe('granted');
});
it.each([
  ['AADSTS90094', 'admin-approval-needed'],
  ['AADSTS65001', 'permission-missing'],
] as const)('preserves read consent when writes fail with %s', async (code, state) => {
  refused = code;
  expect(await manager.ensureMailWrite(account.key)).toEqual({ allowed: false });
  expect(manager.mailWriteStatus(account.key)).toBe(state);
  expect(microsoftConsent(db, account.key, 'outlook-mail')).toBe('granted');
  expect(calls.filter((c) => c.kind === 'interactive')).toHaveLength(3);
});
it('commits no write grant for a mismatched account or an incomplete grant', async () => {
  wrongAccount = true;
  await expect(manager.ensureMailWrite(account.key)).rejects.toThrow(MicrosoftAccountMismatchError);
  expect(manager.mailWriteStatus(account.key)).toBe('not-enabled');
  wrongAccount = false;
  omitWrite = true;
  expect(await manager.ensureMailWrite(account.key)).toEqual({ allowed: false });
  expect(manager.mailWriteStatus(account.key)).toBe('permission-missing');
  expect(microsoftConsent(db, account.key, 'outlook-mail')).toBe('granted');
});
it('uses a separate approval link containing writes and no read-only consent mutation', () => {
  const url = new URL(manager.mailWriteApprovalLink(account.key));
  expect(url.pathname).toContain(tenant);
  expect(url.searchParams.get('scope')?.split(' ')).toContain('https://graph.microsoft.com/Mail.Send');
  expect(url.searchParams.get('scope')?.split(' ')).toContain('https://graph.microsoft.com/Mail.ReadWrite');
  expect(url.searchParams.get('client_id')).toBe('test-client');
});
it('fences a pending interactive grant when the account credential is revoked', async () => {
  wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pending = manager.ensureMailWrite(account.key);
  await new Promise((resolve) => setTimeout(resolve, 0));
  connection.forget(account.key);
  release!();
  expect(await pending).toEqual({ allowed: false });
  expect(manager.mailWriteStatus(account.key)).not.toBe('granted');
  await expect(connection.accessToken(account, 'outlook-mail')).rejects.toThrow();
});
it('never silently returns a write token after revocation during an unchanged-cache refresh', async () => {
  await manager.ensureMailWrite(account.key);
  wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pending = connection.mailWriteAccessToken(account);
  await new Promise((resolve) => setTimeout(resolve, 0));
  connection.forget(account.key);
  release!();
  await expect(pending).rejects.toThrow();
  expect(manager.mailWriteStatus(account.key)).toBe('reconnect-needed');
});

it('rejects a consent callback after a disable/re-enable generation change without forgetting the credential', async () => {
  wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const before = calls.length,
    pending = manager.ensureMailWrite(account.key);
  while (calls.length === before) await new Promise((resolve) => setTimeout(resolve, 0));
  generation += 1;
  release!();
  expect(await pending).toEqual({ allowed: false });
  expect(connection.exists(account.key)).toBe(true);
  expect(manager.mailWriteStatus(account.key)).toBe('not-enabled');
});
