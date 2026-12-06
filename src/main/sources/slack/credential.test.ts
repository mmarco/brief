import { expectPrivateFile } from '../../../../tests/fixtures/private-file';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  deleteSlackCredential,
  hasSlackCredential,
  identitySlackCipher,
  loadSlackCredential,
  saveSlackCredential,
  slackCredentialPath,
  prepareSlackCredential,
  SlackEncryptionUnavailableError,
  SlackSessionUnreadableError,
  sweepSlackCredentials,
  type SlackCipher,
} from './credential';
import { proxyUrlFromPac, resolveSlackProxy } from './proxy';

const dirs: string[] = [];
const dir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'slack-cred-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const CRED = { accountKey: 'slack:T1:U1', teamId: 'T1', userId: 'U1', token: 'xoxc-secret', cookie: 'xoxd-secret' };
// A cipher that visibly changes the bytes, standing in for safeStorage.
const sealing: SlackCipher = {
  encrypt: async (t) => Buffer.from(Buffer.from(t, 'utf8').map((b) => b ^ 0x5a)),
  decrypt: async (d) => Buffer.from(d.map((b) => b ^ 0x5a)).toString('utf8'),
};

describe('Slack credential', () => {
  it('round-trips through the cipher, owner-only, with no plaintext on disk', async () => {
    const d = dir();
    await saveSlackCredential(d, sealing, CRED);
    const raw = readFileSync(slackCredentialPath(d, CRED.accountKey));
    expect(raw.toString('utf8')).not.toContain('xoxc');
    expectPrivateFile(slackCredentialPath(d, CRED.accountKey));
    await expect(loadSlackCredential(d, sealing, CRED.accountKey)).resolves.toEqual({ ...CRED, origin: 'window' });
    expect(hasSlackCredential(d, CRED.accountKey)).toBe(true);
    await deleteSlackCredential(d, CRED.accountKey);
    expect(hasSlackCredential(d, CRED.accountKey)).toBe(false);
  });

  it("keeps the session's origin inside the encrypted payload; one written before origins existed reads as window", async () => {
    const d = dir();
    await saveSlackCredential(d, sealing, { ...CRED, origin: 'pasted' });
    expect(readFileSync(slackCredentialPath(d, CRED.accountKey)).toString('utf8')).not.toContain('pasted');
    await expect(loadSlackCredential(d, sealing, CRED.accountKey)).resolves.toMatchObject({ origin: 'pasted' });
    await saveSlackCredential(d, sealing, { ...CRED, origin: 'window' });
    await expect(loadSlackCredential(d, sealing, CRED.accountKey)).resolves.toMatchObject({ origin: 'window' });
    // An older build's payload: no origin field at all.
    writeFileSync(
      slackCredentialPath(d, CRED.accountKey),
      await sealing.encrypt(JSON.stringify({ version: 1, ...CRED })),
    );
    await expect(loadSlackCredential(d, sealing, CRED.accountKey)).resolves.toEqual({ ...CRED, origin: 'window' });
    // Anything else is no origin Brief knows: treated as Brief's own window session.
    writeFileSync(
      slackCredentialPath(d, CRED.accountKey),
      await sealing.encrypt(JSON.stringify({ version: 1, ...CRED, origin: 'other' })),
    );
    await expect(loadSlackCredential(d, sealing, CRED.accountKey)).resolves.toMatchObject({ origin: 'window' });
  });

  it('refuses a file that names another account, is unreadable, or when encryption is unavailable', async () => {
    const d = dir();
    await saveSlackCredential(d, identitySlackCipher, CRED);
    writeFileSync(slackCredentialPath(d, 'slack:T2:U2'), readFileSync(slackCredentialPath(d, CRED.accountKey)));
    await expect(loadSlackCredential(d, identitySlackCipher, 'slack:T2:U2')).resolves.toBeNull();
    writeFileSync(slackCredentialPath(d, CRED.accountKey), 'garbage');
    await expect(loadSlackCredential(d, identitySlackCipher, CRED.accountKey)).resolves.toBeNull();
    await expect(saveSlackCredential(d, null, CRED)).rejects.toThrow('slack-encryption-unavailable');
  });

  // Value: protects=a credential file secure storage cannot decrypt (no cipher, the Keychain refusing) is reported as unreadable, distinct from no credential at all, so a check fails visibly instead of reading as a missing session or silently running nothing; fails_when=loadSlackCredential returns null for an undecryptable file or a missing cipher; why_new=e1d080e1 review (a null cipher made every check succeed reading nothing); seam=the cipher
  it('throws for a file it cannot decrypt, and returns null only when there is no file', async () => {
    const d = dir();
    await expect(loadSlackCredential(d, null, CRED.accountKey)).resolves.toBeNull();
    await expect(
      loadSlackCredential(
        d,
        {
          encrypt: sealing.encrypt,
          decrypt: async () => {
            throw new Error('keychain denied');
          },
        },
        CRED.accountKey,
      ),
    ).resolves.toBeNull();
    await saveSlackCredential(d, sealing, CRED);
    const refusing: SlackCipher = {
      encrypt: sealing.encrypt,
      decrypt: async () => {
        throw new Error('keychain denied');
      },
    };
    await expect(loadSlackCredential(d, refusing, CRED.accountKey)).rejects.toBeInstanceOf(SlackSessionUnreadableError);
    await expect(loadSlackCredential(d, refusing, CRED.accountKey)).rejects.toMatchObject({
      code: 'slack-session-unreadable',
    });
    await expect(loadSlackCredential(d, null, CRED.accountKey)).rejects.toBeInstanceOf(SlackSessionUnreadableError);
    await expect(loadSlackCredential(d, sealing, CRED.accountKey)).resolves.toMatchObject({ token: CRED.token });
  });
});

describe('a prepared Slack credential', () => {
  const files = (d: string): string[] => readdirSync(join(d, 'slack-accounts')).sort();
  it('replaces nothing until commit; undo puts back the earlier file or removes a new one; discard leaves no trace', async () => {
    const d = dir();
    const fresh = await prepareSlackCredential(d, sealing, CRED);
    expect(hasSlackCredential(d, CRED.accountKey)).toBe(false);
    const undoNew = fresh.commit();
    expect(hasSlackCredential(d, CRED.accountKey)).toBe(true);
    expectPrivateFile(slackCredentialPath(d, CRED.accountKey));
    undoNew();
    expect(hasSlackCredential(d, CRED.accountKey)).toBe(false);
    await saveSlackCredential(d, sealing, CRED);
    const before = readFileSync(slackCredentialPath(d, CRED.accountKey));
    const newer = await prepareSlackCredential(d, sealing, { ...CRED, token: 'xoxc-newer' });
    await expect(loadSlackCredential(d, sealing, CRED.accountKey)).resolves.toMatchObject({ token: 'xoxc-secret' });
    const undo = newer.commit();
    expect(() => newer.commit()).toThrow('slack-credential-settled');
    await expect(loadSlackCredential(d, sealing, CRED.accountKey)).resolves.toMatchObject({ token: 'xoxc-newer' });
    undo();
    expect(readFileSync(slackCredentialPath(d, CRED.accountKey)).equals(before)).toBe(true);
    const dropped = await prepareSlackCredential(d, sealing, { ...CRED, token: 'xoxc-dropped' });
    dropped.discard();
    expect(files(d)).toEqual([basename(slackCredentialPath(d, CRED.accountKey))]);
    // A failed encryption writes nothing.
    await expect(prepareSlackCredential(d, null, { ...CRED, token: 'xoxc-lost' })).rejects.toThrow(
      'slack-encryption-unavailable',
    );
    expect(readFileSync(slackCredentialPath(d, CRED.accountKey)).equals(before)).toBe(true);
  });

  // Value: protects=a cipher that cannot encrypt (safeStorage unavailable, the Keychain refusing) is reported as secure storage being unavailable, the error the sign-in maps to 'encryption-unavailable', and leaves the file in place untouched; fails_when=the cipher's own rejection escapes as a plain Error (read as 'verify-failed'), or a half-written file is left behind; why_new=pass-3 review finding on add-slack-source (only a missing cipher produced SlackEncryptionUnavailableError); seam=the cipher (a rejecting stand-in for safeStorage)
  it('a cipher that cannot encrypt is secure storage unavailable, for saving and preparing alike, and writes nothing', async () => {
    const d = dir();
    await saveSlackCredential(d, sealing, CRED);
    const before = readFileSync(slackCredentialPath(d, CRED.accountKey));
    const refusing = {
      encrypt: async (): Promise<Buffer> => {
        throw new Error('keychain locked');
      },
      decrypt: sealing.decrypt,
    };
    for (const write of [
      () => saveSlackCredential(d, refusing, { ...CRED, token: 'xoxc-lost' }),
      () => prepareSlackCredential(d, refusing, { ...CRED, token: 'xoxc-lost' }),
    ]) {
      const error = await write().then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(SlackEncryptionUnavailableError);
      expect((error as Error).cause).toMatchObject({ message: 'keychain locked' });
    }
    expect(files(d)).toEqual([basename(slackCredentialPath(d, CRED.accountKey))]);
    expect(readFileSync(slackCredentialPath(d, CRED.accountKey)).equals(before)).toBe(true);
  });

  it("the boot sweep keeps only the named accounts' files and removes half-written ones", async () => {
    const d = dir();
    const other = { ...CRED, accountKey: 'slack:T2:U2', teamId: 'T2', userId: 'U2' };
    await saveSlackCredential(d, sealing, CRED);
    await saveSlackCredential(d, sealing, other);
    writeFileSync(`${slackCredentialPath(d, CRED.accountKey)}.abandoned.tmp`, 'x');
    expect(await sweepSlackCredentials(d, [CRED.accountKey])).toBe(2);
    expect(hasSlackCredential(d, CRED.accountKey)).toBe(true);
    expect(hasSlackCredential(d, other.accountKey)).toBe(false);
    expect(files(d)).toHaveLength(1);
    expect(await sweepSlackCredentials(dir(), [])).toBe(0);
  });

  // Value: protects=a sign-in that commits its credential while the boot sweep runs keeps it, and its half-written file is not pulled from under it; fails_when=the sweep decides from one list taken before it began, or removes .tmp files during a sign-in; why_new=the sweep computed keep once and could delete a just-committed credential; seam=none
  it('the boot sweep asks again before each removal and leaves half-written files while a sign-in runs', async () => {
    const d = dir();
    const late = { ...CRED, accountKey: 'slack:T3:U3', teamId: 'T3', userId: 'U3' };
    const orphan = { ...CRED, accountKey: 'slack:T4:U4', teamId: 'T4', userId: 'U4' };
    await saveSlackCredential(d, sealing, late);
    await saveSlackCredential(d, sealing, orphan);
    const inFlight = `${slackCredentialPath(d, CRED.accountKey)}.signing.tmp`;
    writeFileSync(inFlight, 'x');
    // A sign-in commits `late` (and enables its workspace) after the sweep began.
    let held: string[] = [];
    const keep = (): string[] => held;
    const sweep = sweepSlackCredentials(d, keep, { signingIn: () => true });
    held = [late.accountKey];
    expect(await sweep).toBe(1);
    expect(hasSlackCredential(d, late.accountKey)).toBe(true);
    expect(hasSlackCredential(d, orphan.accountKey)).toBe(false);
    expect(readdirSync(d + '/slack-accounts')).toContain(basename(inFlight));
    // The next boot, with no sign-in running, removes what the sign-in left.
    expect(await sweepSlackCredentials(d, keep, { signingIn: () => false })).toBe(1);
    expect(readdirSync(d + '/slack-accounts')).not.toContain(basename(inFlight));
  });
});

describe('Slack proxy', () => {
  it('reads the first usable proxy and passes none for DIRECT', async () => {
    expect(proxyUrlFromPac('PROXY proxy.corp:8080; DIRECT')).toBe('http://proxy.corp:8080');
    expect(proxyUrlFromPac('HTTPS secure.corp:443')).toBe('https://secure.corp:443');
    expect(proxyUrlFromPac('DIRECT')).toBeUndefined();
    expect(proxyUrlFromPac('SOCKS5 s:1080; DIRECT')).toBeUndefined();
    expect(proxyUrlFromPac('PROXY bad host;rm:1')).toBeUndefined();
    await expect(resolveSlackProxy({ resolveProxy: async () => 'PROXY p:3128' })).resolves.toBe('http://p:3128');
    await expect(
      resolveSlackProxy({
        resolveProxy: async () => {
          throw new Error('x');
        },
      }),
    ).resolves.toBeUndefined();
  });
});
