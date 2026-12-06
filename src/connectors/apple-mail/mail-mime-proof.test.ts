import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { extractSavedMailAttachment, inspectSavedMailSource, verifySavedMailSource } from './mail-mime-proof';

const sha = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(attachment: string): Promise<{ root: string; relativePath: string }> {
  const root = await mkdtemp(join(tmpdir(), 'brief-mail-proof-'));
  roots.push(root);
  const relativePath = '123.emlx';
  const mime = [
    'From: me@example.test',
    'To: you@example.test',
    'Subject: Proof',
    'In-Reply-To: <parent@example.test>',
    'References: <root@example.test> <parent@example.test>',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="bound"',
    '',
    '--bound',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<strong>Done</strong>',
    '--bound',
    'Content-Type: application/octet-stream; name="report.bin"',
    'Content-Disposition: attachment; filename="report.bin"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(attachment).toString('base64'),
    '--bound--',
    '',
  ].join('\r\n');
  await writeFile(join(root, relativePath), `${Buffer.byteLength(mime)}\n${mime}`);
  return { root, relativePath };
}

describe('stored Apple Mail MIME proof', () => {
  it('extracts only the exact inspected decoded bytes to an owned path', async () => {
    const { root, relativePath } = await fixture('exact-bytes');
    const inspected = await inspectSavedMailSource(root, relativePath, new AbortController().signal);
    if (inspected.kind !== 'verified') throw new Error('expected verified source');
    expect(inspected.headers).toEqual(
      expect.arrayContaining([
        { name: 'In-Reply-To', value: '<parent@example.test>' },
        { name: 'References', value: '<root@example.test> <parent@example.test>' },
      ]),
    );
    const destination = join(root, 'owned.bin');
    await extractSavedMailAttachment(join(root, relativePath), inspected, 0, destination, new AbortController().signal);
    expect(await readFile(destination, 'utf8')).toBe('exact-bytes');
  });
  it('verifies decoded attachment bytes and HTML from the actual saved source', async () => {
    const { root, relativePath } = await fixture('exact-bytes');
    const proof = await verifySavedMailSource(
      root,
      relativePath,
      {
        html: '<strong>Done</strong>',
        attachments: [{ name: 'report.bin', sha256: sha('exact-bytes'), size: 11 }],
      },
      new AbortController().signal,
    );
    expect(proof.kind).toBe('verified');
  });

  it('rejects altered attachment bytes even when filename and size agree', async () => {
    const { root, relativePath } = await fixture('other-bytes');
    const proof = await verifySavedMailSource(
      root,
      relativePath,
      {
        html: '<strong>Done</strong>',
        attachments: [{ name: 'report.bin', sha256: sha('exact-bytes'), size: 11 }],
      },
      new AbortController().signal,
    );
    expect(proof.kind).toBe('mismatch');
  });
});
