/**
 * Outlook's Allow star sync (complete-uat-ws03-chat-threads-stars D7, PR5): the incremental Mail.ReadWrite consent for
 * the held account, its recorded state, and the grant MessageStarSync checks, which a compose grant also satisfies.
 */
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
import { setMailWriteConsent } from '../../db/email-compose/consent';
import { starWriteConsent } from '../../db/microsoft/microsoftStarConsent';
import { MicrosoftConnection, type MicrosoftSignIn } from './microsoftConnection';
import { MicrosoftAuthError, type MicrosoftAuthPort, type MicrosoftTokenResult } from './authPort';
import { createStarWriteConsent } from './starWriteConsent';

const tenant = '11111111-1111-1111-1111-111111111111';
let db: Db, directory: string, connection: MicrosoftConnection, account: MicrosoftAccount;
let manager: ReturnType<typeof createStarWriteConsent>;
let calls: { kind: string; scopes: readonly string[]; hint?: string | undefined }[];
let refused: string | null, omitWrite: boolean;
let release: (() => void) | null, wait: Promise<void> | null;
let generation: number | null;
function result(scopes: readonly string[]): MicrosoftTokenResult {
  return {
    accessToken: 'me@contoso.test',
    expiresAtMs: 1_000_000,
    tenantId: tenant,
    username: 'me@contoso.test',
    homeAccountId: 'me@contoso.test',
    scopes: scopes.filter((s) => !omitWrite || !s.endsWith('/Mail.ReadWrite')),
  };
}
const auth: MicrosoftAuthPort = {
  async interactive(input) {
    calls.push({ kind: 'interactive', scopes: input.scopes, hint: input.loginHint });
    if (wait) await wait;
    if (refused) throw new MicrosoftAuthError(refused);
    return { result: result(input.scopes), cache: 'cache:me' };
  },
  async silent(input) {
    calls.push({ kind: 'silent', scopes: input.scopes });
    return { result: result(input.scopes), cache: input.cache };
  },
};
beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'brief-star-write-'));
  db = open(':memory:');
  calls = [];
  refused = null;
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
  manager = createStarWriteConsent({
    db: () => db,
    connection: () => connection,
    now: () => 2,
    accountGeneration: () => generation,
  });
});
afterEach(() => {
  release?.();
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

it('asks Mail.ReadWrite for the held account only on Allow star sync, and then allows star sync', async () => {
  expect(calls.flatMap((c) => c.scopes)).not.toContain('https://graph.microsoft.com/Mail.ReadWrite');
  expect(manager.starSyncGranted(account.key)).toBe(false);
  expect(await manager.ensureStarWrite(account.key)).toEqual({ allowed: true });
  expect(calls.at(-1)).toMatchObject({ kind: 'interactive', hint: account.address });
  expect(calls.at(-1)?.scopes).toContain('https://graph.microsoft.com/Mail.ReadWrite');
  expect(calls.at(-1)?.scopes).not.toContain('https://graph.microsoft.com/Mail.Send');
  expect(starWriteConsent(db, account.key)).toBe('granted');
  expect(manager.starSyncGranted(account.key)).toBe(true);
  // Reading is unchanged.
  expect(microsoftConsent(db, account.key, 'outlook-mail')).toBe('granted');
});

it('an existing compose grant allows star sync without asking', () => {
  setMailWriteConsent(db, account.key, 'granted', 1);
  expect(manager.starSyncGranted(account.key)).toBe(true);
  expect(calls.filter((c) => c.kind === 'interactive')).toHaveLength(2);
});

it.each([
  ['AADSTS90094', 'admin-approval-needed', { allowed: false, needsAdminApproval: true }],
  ['AADSTS65001', 'permission-missing', { allowed: false }],
  ['access_denied', 'permission-missing', { allowed: false }],
] as const)('a refusal %s is recorded as %s and star sync stays off', async (code, state, answer) => {
  refused = code;
  expect(await manager.ensureStarWrite(account.key)).toEqual(answer);
  expect(starWriteConsent(db, account.key)).toBe(state);
  expect(manager.starSyncGranted(account.key)).toBe(false);
  expect(microsoftConsent(db, account.key, 'outlook-mail')).toBe('granted');
});

it('a grant without Mail.ReadWrite is no grant', async () => {
  omitWrite = true;
  expect(await manager.ensureStarWrite(account.key)).toEqual({ allowed: false });
  expect(starWriteConsent(db, account.key)).toBe('permission-missing');
});

it('cancelled or busy consents record nothing', async () => {
  refused = 'user_cancelled';
  expect(await manager.ensureStarWrite(account.key)).toEqual({ allowed: false });
  expect(starWriteConsent(db, account.key)).toBe('not-enabled');
  refused = null;
  wait = new Promise((resolve) => (release = resolve));
  const first = manager.ensureStarWrite(account.key);
  expect(await manager.ensureStarWrite(account.key)).toEqual({ allowed: false, busy: true });
  release!();
  expect(await first).toEqual({ allowed: true });
});

it('a disconnected or changing account neither asks nor allows', async () => {
  generation = null;
  expect(await manager.ensureStarWrite(account.key)).toEqual({ allowed: false });
  expect(calls.filter((c) => c.kind === 'interactive')).toHaveLength(2);
  generation = 1;
  expect(await manager.ensureStarWrite(account.key)).toEqual({ allowed: true });
  // Its credential forgotten (Disconnect with keep): no grant, whatever was recorded.
  connection.forget(account.key);
  expect(manager.starSyncGranted(account.key)).toBe(false);
  expect(manager.starSyncGranted('unknown')).toBe(false);
});
