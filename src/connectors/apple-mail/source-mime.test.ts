import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { indexMailMime, safeMailSourcePath, addSeparateMailFiles } from './source-mime';
import { buildEmlxFile, buildFixtureEnvelopeIndex } from './test-fixtures';
import { MailTransferDecoder } from './transfer-decoder';
const signal = () => new AbortController().signal;
const mime =
  'X-Test: first\r\nX-Test: second\r\nContent-Type: multipart/mixed; boundary="b"\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nbody\r\n--b\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename*=utf-8\'\'hello%20world.pdf\r\nContent-Transfer-Encoding: base64\r\n\r\ncGRm\r\n--b--\r\n';
describe('source MIME indexing', () => {
  it('indexes duplicate headers and offset-backed parts without copying attachment bytes into descriptors', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mail-mime-'));
    try {
      writeFileSync(join(root, '1.emlx'), buildEmlxFile(mime));
      const result = await indexMailMime(root, '1.emlx', false, signal());
      expect(result.headers.filter((h) => h.name === 'X-Test').map((h) => h.value)).toEqual(['first', 'second']);
      expect(result.coverage).toBe('complete');
      expect(result.attachments).toHaveLength(2);
      expect(result.attachments[1]).toMatchObject({
        partKey: '1.2',
        filename: 'hello world.pdf',
        bodyFormat: null,
        locator: { encoding: 'base64' },
      });
      expect(JSON.stringify(result)).not.toContain('cGRm');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('never uses a forwarded message attachment as the main body and reports incomplete coverage', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mail-mime-'));
    try {
      writeFileSync(join(root, '1.emlx'), buildEmlxFile(mime.replace('application/pdf', 'message/rfc822')));
      const result = await indexMailMime(root, '1.emlx', true, signal());
      expect(result.coverage).toBe('unknown');
      expect(result.attachments.filter((a) => a.bodyFormat)).toHaveLength(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('resolves only the observed message/part attachment association and rejects symlink escape', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mail-mime-'));
    const db = buildFixtureEnvelopeIndex([]);
    try {
      db.exec('CREATE TABLE attachments(message INTEGER,attachment_id TEXT,name TEXT)');
      db.prepare('INSERT INTO attachments VALUES(?,?,?)').run(1, '2', 'hello world.pdf');
      const dir = join(root, 'ACCOUNT/Inbox.mbox/UUID/Data');
      mkdirSync(join(dir, 'Messages'), { recursive: true });
      const file = join(dir, 'Messages/1.emlx');
      writeFileSync(file, buildEmlxFile(mime));
      const result = await indexMailMime(root, 'ACCOUNT/Inbox.mbox/UUID/Data/Messages/1.emlx', true, signal());
      mkdirSync(join(dir, 'Attachments/1/2'), { recursive: true });
      writeFileSync(join(dir, 'Attachments/1/2/hello world.pdf'), 'pdf');
      await addSeparateMailFiles(db, root, file, 1, result);
      expect(result.attachments[1]?.locator).toMatchObject({ encoding: 'binary', start: 0, end: 3 });
      symlinkSync(tmpdir(), join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
      await expect(safeMailSourcePath(root, 'escape/file')).rejects.toThrow('unsafe-mail-source-symlink');
      await expect(safeMailSourcePath(root, '../file')).rejects.toThrow();
    } finally {
      db.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
describe('streaming transfer decoder', () => {
  const decode = async (encoding: string, chunks: string[]) => {
    const bytes: Buffer[] = [];
    await pipeline(
      Readable.from(chunks.map((s) => Buffer.from(s, 'latin1'))),
      new MailTransferDecoder(encoding),
      new Writable({
        write(b, _e, cb) {
          bytes.push(b as Buffer);
          cb();
        },
      }),
    );
    return Buffer.concat(bytes).toString('utf8');
  };
  it('decodes base64 and QP across arbitrary boundaries', async () => {
    expect(await decode('base64', ['a', 'GVs', 'bG8='])).toBe('hello');
    expect(await decode('quoted-printable', ['hello=', '20worl', 'd=\r', '\n!'])).toBe('hello world!');
  });
  it('rejects malformed and incomplete encodings instead of publishing truncated bytes', async () => {
    for (const chunks of [['a'], ['aGVsbG8=!'], ['aGVsbG8=', 'aGVsbG8=']])
      await expect(decode('base64', chunks)).rejects.toThrow();
    await expect(decode('quoted-printable', ['x=ZQ'])).rejects.toThrow();
  });
});
it('recovers a stale emlx count, prefers HTML alternatives and leaves zero-byte partial resources unavailable', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mail-mime-'));
  try {
    const rfc =
      'Content-Type: multipart/alternative; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\ntext\r\n--b\r\nContent-Type: text/html\r\n\r\n<b>html</b>\r\n--b--\r\n';
    writeFileSync(join(root, '1.emlx'), Buffer.from('1\n' + rfc + '<?xml version="1.0"?><plist/>'));
    const result = await indexMailMime(root, '1.emlx', false, signal());
    expect(result.coverage).toBe('complete');
    expect(result.attachments).toHaveLength(1);
    expect(result.attachments[0]?.bodyFormat).toBe('html');
    writeFileSync(join(root, '1.emlx'), buildEmlxFile('Content-Type: text/plain\r\n\r\n'));
    expect((await indexMailMime(root, '1.emlx', true, signal())).attachments[0]?.locator).toBeNull();
    expect((await indexMailMime(root, '1.emlx', false, signal())).attachments[0]?.locator).not.toBeNull();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
it('marks encrypted MIME and unknown separate associations without guessing by filename', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mail-mime-'));
  const db = buildFixtureEnvelopeIndex([]);
  try {
    db.exec(
      "CREATE TABLE attachments(message INTEGER,attachment_id TEXT,name TEXT);INSERT INTO attachments VALUES(1,'unknown','hello world.pdf')",
    );
    const dir = join(root, 'ACCOUNT/Inbox.mbox/UUID/Data/Messages');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, '1.emlx');
    writeFileSync(path, buildEmlxFile(mime));
    const result = await indexMailMime(root, 'ACCOUNT/Inbox.mbox/UUID/Data/Messages/1.emlx', false, signal());
    await addSeparateMailFiles(db, root, path, 1, result);
    expect(result.coverage).toBe('unknown');
    expect(result.attachments[1]?.locator?.encoding).toBe('base64');
    writeFileSync(join(root, '2.emlx'), buildEmlxFile('Content-Type: application/pkcs7-mime\r\n\r\nencrypted'));
    expect((await indexMailMime(root, '2.emlx', false, signal())).encrypted).toBe(true);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it('rejects two competing separate-file associations in a sharded mailbox', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mail-mime-')),
    db = buildFixtureEnvelopeIndex([]);
  try {
    const base = 'ACCOUNT/Inbox.mbox/UUID/Data';
    const rel = base + '/1/Messages/1.emlx';
    mkdirSync(join(root, base, '1/Messages'), { recursive: true });
    writeFileSync(join(root, rel), buildEmlxFile(mime));
    db.exec(
      "CREATE TABLE attachments(message INTEGER,attachment_id TEXT,name TEXT);INSERT INTO attachments VALUES(1,'2','hello world.pdf')",
    );
    for (const dir of [base, base + '/1']) {
      mkdirSync(join(root, dir, 'Attachments/1/2'), { recursive: true });
      writeFileSync(join(root, dir, 'Attachments/1/2/hello world.pdf'), 'pdf');
    }
    const result = await indexMailMime(root, rel, true, signal());
    await expect(addSeparateMailFiles(db, root, join(root, rel), 1, result)).rejects.toThrow(
      'mail-attachment-association-ambiguous',
    );
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it('rejects attachment names that escape their exact message and part directory', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mail-mime-')),
    db = buildFixtureEnvelopeIndex([]);
  try {
    const base = 'ACCOUNT/Inbox.mbox/UUID/Data',
      rel = base + '/Messages/1.emlx';
    mkdirSync(join(root, base, 'Messages'), { recursive: true });
    writeFileSync(join(root, rel), buildEmlxFile(mime));
    writeFileSync(join(root, base, 'Messages/2.emlx'), 'unrelated message');
    db.exec('CREATE TABLE attachments(message INTEGER,attachment_id TEXT,name TEXT)');
    for (const name of ['../../../Messages/2.emlx', '..', '.', 'a/b', 'a\\b', 'bad\0name']) {
      db.prepare('DELETE FROM attachments').run();
      db.prepare('INSERT INTO attachments VALUES(?,?,?)').run(1, '2', name);
      const result = await indexMailMime(root, rel, false, signal());
      const original = result.attachments[1]!.locator;
      await expect(addSeparateMailFiles(db, root, join(root, rel), 1, result)).rejects.toThrow(
        'unsafe-mail-attachment-name',
      );
      expect(result.attachments[1]!.locator).toEqual(original);
    }
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
