import { expectPrivateFile } from '../../../tests/fixtures/private-file';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  deleteMicrosoftCache,
  loadMicrosoftCache,
  microsoftCacheExists,
  saveMicrosoftCache,
  type MicrosoftCipher,
} from './credentialStore';

const rot: MicrosoftCipher = {
  encrypt: async (t) => Buffer.from([...Buffer.from(t, 'utf8')].map((b) => b ^ 0x5a)),
  decrypt: async (b) => Buffer.from([...b].map((x) => x ^ 0x5a)).toString('utf8'),
};
let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'brief-ms-cache-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const A = '9188040d-6c67-4c5b-b112-36a304b66dad:me@contoso.com';
const B = '11111111-1111-1111-1111-111111111111:me@contoso.com';

describe('Microsoft token cache store', () => {
  it('keeps one encrypted file per account, never in plain text', async () => {
    await saveMicrosoftCache(dir, rot, A, '{"RefreshToken":{"secret-a":1}}');
    await saveMicrosoftCache(dir, rot, B, '{"RefreshToken":{"secret-b":1}}');
    expect(await loadMicrosoftCache(dir, rot, A)).toContain('secret-a');
    expect(await loadMicrosoftCache(dir, rot, B)).toContain('secret-b');
    const files = readdirSync(join(dir, 'microsoft-accounts'));
    expect(files).toHaveLength(2);
    for (const f of files) {
      expect(readFileSync(join(dir, 'microsoft-accounts', f), 'utf8')).not.toContain('secret');
      expectPrivateFile(join(dir, 'microsoft-accounts', f));
    }
  });
  it('refuses a file that names another account', async () => {
    await saveMicrosoftCache(dir, rot, A, 'x');
    const [file] = readdirSync(join(dir, 'microsoft-accounts'));
    // Copy A's file over B's name: the payload still names A.
    const { copyFileSync } = await import('node:fs');
    const { createHash } = await import('node:crypto');
    copyFileSync(
      join(dir, 'microsoft-accounts', file!),
      join(dir, 'microsoft-accounts', `${createHash('sha256').update(B).digest('hex')}.bin`),
    );
    expect(await loadMicrosoftCache(dir, rot, B)).toBeNull();
  });
  it('treats a file it cannot decrypt (a re-signed bundle) as missing, without throwing or logging its content', async () => {
    await saveMicrosoftCache(dir, rot, A, '{"RefreshToken":{"secret-a":1}}');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const broken: MicrosoftCipher = {
      ...rot,
      decrypt: async () => Promise.reject(new Error('Error while decrypting the ciphertext')),
    };
    try {
      expect(await loadMicrosoftCache(dir, broken, A)).toBeNull();
      expect(warn.mock.calls.flat().join(' ')).not.toContain('secret');
    } finally {
      warn.mockRestore();
    }
  });
  it('removes its temp file when the write cannot be put in place, and reports the failure', async () => {
    const { mkdirSync } = await import('node:fs');
    const { createHash } = await import('node:crypto');
    // The target is a directory, so the rename fails after the temp file was written.
    mkdirSync(join(dir, 'microsoft-accounts', `${createHash('sha256').update(A).digest('hex')}.bin`), {
      recursive: true,
    });
    await expect(saveMicrosoftCache(dir, rot, A, 'x')).rejects.toThrow();
    expect(readdirSync(join(dir, 'microsoft-accounts')).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });
  it('reports existence without decrypting, and deletes', async () => {
    expect(microsoftCacheExists(dir, A)).toBe(false);
    await saveMicrosoftCache(dir, rot, A, 'x');
    expect(microsoftCacheExists(dir, A)).toBe(true);
    deleteMicrosoftCache(dir, A);
    expect(microsoftCacheExists(dir, A)).toBe(false);
  });
});
