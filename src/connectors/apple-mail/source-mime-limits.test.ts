import { it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { indexMailMime } from './source-mime';
import { buildEmlxFile } from './test-fixtures';
import { MailTransferDecoder } from './transfer-decoder';

it('rejects malformed frames, overlong headers and missing multipart boundaries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mail-mime-limits-'));
  try {
    for (const [bytes, error] of [
      [Buffer.from('not-a-count\nbody'), 'mail-emlx-frame'],
      [buildEmlxFile('X-Large: ' + 'a'.repeat(8192) + '\r\n\r\nbody'), 'mail-mime-header-limit'],
      [buildEmlxFile('Content-Type: multipart/mixed\r\n\r\nbody'), 'mail-mime-boundary'],
    ] as const) {
      writeFileSync(join(root, '1.emlx'), bytes);
      await expect(indexMailMime(root, '1.emlx', false, new AbortController().signal)).rejects.toThrow(error);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('marks truncated frames and unclosed multiparts partial without claiming full resources', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mail-mime-limits-'));
  try {
    writeFileSync(join(root, '1.emlx'), '9999\nContent-Type: text/plain\r\n\r\nincomplete');
    const truncated = await indexMailMime(root, '1.emlx', false, new AbortController().signal);
    expect(truncated).toMatchObject({ partial: true, coverage: 'unknown' });
    expect(truncated.attachments[0]?.locator).toBeNull();
    writeFileSync(
      join(root, '1.emlx'),
      buildEmlxFile(
        'Content-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nincomplete',
      ),
    );
    const unclosed = await indexMailMime(root, '1.emlx', false, new AbortController().signal);
    expect(unclosed).toMatchObject({ partial: true, coverage: 'unknown' });
    expect(unclosed.attachments[0]?.bodyFormat).toBe('text');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('preserves binary bytes, accepts terminal LF soft breaks and rejects unsupported encodings', async () => {
  const decode = async (encoding: string, input: Buffer[]) => {
    const output: Buffer[] = [];
    await pipeline(
      Readable.from(input),
      new MailTransferDecoder(encoding),
      new Writable({
        write(chunk: Buffer, _encoding, done) {
          output.push(chunk);
          done();
        },
      }),
    );
    return Buffer.concat(output);
  };
  const bytes = Buffer.from([0, 10, 13, 128, 255]);
  for (const encoding of ['binary', '7bit', '8bit', '']) expect(await decode(encoding, [bytes])).toEqual(bytes);
  expect(await decode('quoted-printable', [Buffer.from('text='), Buffer.from('\n')])).toEqual(Buffer.from('text'));
  await expect(decode('quoted-printable', [Buffer.from('text=')])).rejects.toThrow('mail-incomplete-transfer-encoding');
  expect(() => new MailTransferDecoder('x-unknown')).toThrow('mail-unsupported-transfer-encoding');
});
