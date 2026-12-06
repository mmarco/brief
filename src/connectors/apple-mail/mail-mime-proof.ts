import { createHash } from 'node:crypto';
import { open, readFile, realpath, stat, unlink } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { Readable } from 'node:stream';
import { unframeEmlx, parseEmlxBuffer } from './emlx';
import { indexMailMime } from './source-mime';
import { MailTransferDecoder } from './transfer-decoder';

const MAX_SOURCE_BYTES = 40 * 1024 * 1024;
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export type MailMimeProof =
  | { kind: 'verified'; sourceSha256: string; attachments: readonly { name: string; size: number; sha256: string }[] }
  | { kind: 'mismatch'; code: string };

export type MailMimeInspection =
  | {
      kind: 'verified';
      sourceSha256: string;
      body: string;
      mimeType: 'text/html' | 'text/plain';
      headers: readonly { name: string; value: string }[];
      attachments: readonly {
        name: string;
        mimeType: string;
        size: number;
        sha256: string;
        locator: { start: number; end: number; encoding: string };
      }[];
    }
  | { kind: 'mismatch'; code: string };

async function decodedHash(
  raw: Buffer,
  encoding: string,
  signal: AbortSignal,
): Promise<{ size: number; sha256: string }> {
  const hash = createHash('sha256');
  let size = 0;
  const source = Readable.from([raw]);
  const stream = source.pipe(new MailTransferDecoder(encoding));
  for await (const chunk of stream) {
    if (signal.aborted) throw new Error('aborted');
    const bytes = chunk as Buffer;
    size += bytes.length;
    if (size > MAX_ATTACHMENT_BYTES) throw new Error('mail-attachment-too-large');
    hash.update(bytes);
  }
  return { size, sha256: hash.digest('hex') };
}

/** Reads only an already resolved local Mail source file; never acquires from a provider. */
export async function verifySavedMailSource(
  root: string,
  relativePath: string,
  expected: { html: string; attachments: readonly { name: string; size: number; sha256: string }[] },
  signal: AbortSignal,
): Promise<MailMimeProof> {
  const actual = await inspectSavedMailSource(root, relativePath, signal);
  if (actual.kind === 'mismatch') return actual;
  if (actual.mimeType !== 'text/html' || actual.body.trimEnd() !== expected.html.trimEnd())
    return { kind: 'mismatch', code: 'html-mismatch' };
  if (actual.attachments.length !== expected.attachments.length) return { kind: 'mismatch', code: 'attachment-count' };
  for (let i = 0; i < actual.attachments.length; i++) {
    const part = actual.attachments[i]!;
    const wanted = expected.attachments[i]!;
    if (part.name !== wanted.name) return { kind: 'mismatch', code: 'attachment-identity' };
    if (part.size !== wanted.size || part.sha256 !== wanted.sha256)
      return { kind: 'mismatch', code: 'attachment-bytes' };
  }
  return {
    kind: 'verified',
    sourceSha256: actual.sourceSha256,
    attachments: actual.attachments.map(({ name, size, sha256 }) => ({ name, size, sha256 })),
  };
}

/** Exact bytes from an account-qualified, readonly `.emlx`; independent of old private draft state. */
export async function inspectSavedMailSource(
  root: string,
  relativePath: string,
  signal: AbortSignal,
): Promise<MailMimeInspection> {
  if (signal.aborted || !relativePath || isAbsolute(relativePath) || relativePath.split(/[\\/]/).includes('..'))
    return { kind: 'mismatch', code: 'invalid-source-path' };
  const safeRoot = await realpath(root);
  const path = await realpath(join(safeRoot, relativePath));
  if (path !== safeRoot && !path.startsWith(safeRoot + sep)) return { kind: 'mismatch', code: 'source-outside-root' };
  if (relative(safeRoot, path).startsWith('..')) return { kind: 'mismatch', code: 'source-outside-root' };
  const before = await stat(path);
  if (!before.isFile() || before.size > MAX_SOURCE_BYTES) return { kind: 'mismatch', code: 'source-size' };
  const index = await indexMailMime(safeRoot, relativePath, false, signal);
  if (index.coverage !== 'complete' || index.partial || index.encrypted)
    return { kind: 'mismatch', code: 'incomplete-source' };
  const data = await readFile(path);
  const after = await stat(path);
  if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ino !== after.ino)
    return { kind: 'mismatch', code: 'source-changed' };
  const frame = unframeEmlx(data);
  if (frame.truncated) return { kind: 'mismatch', code: 'source-truncated' };
  const body = parseEmlxBuffer(data, false);
  if (body.status !== 'ok' || (body.mimeType !== 'text/html' && body.mimeType !== 'text/plain'))
    return { kind: 'mismatch', code: 'body-unavailable' };
  const actualParts = index.attachments.filter((part) => part.bodyFormat === null);
  const attachments: Array<{
    name: string;
    mimeType: string;
    size: number;
    sha256: string;
    locator: { start: number; end: number; encoding: string };
  }> = [];
  for (const part of actualParts) {
    if (!part.locator || !part.filename || part.locator.end > data.length)
      return { kind: 'mismatch', code: 'attachment-identity' };
    const bytes = await decodedHash(data.subarray(part.locator.start, part.locator.end), part.locator.encoding, signal);
    attachments.push({
      name: part.filename,
      mimeType: part.mimeType,
      ...bytes,
      locator: {
        start: part.locator.start,
        end: part.locator.end,
        encoding: part.locator.encoding,
      },
    });
  }
  return {
    kind: 'verified',
    sourceSha256: createHash('sha256').update(frame.rfc822).digest('hex'),
    body: body.body,
    mimeType: body.mimeType,
    headers: index.headers,
    attachments,
  };
}

/** Copies one previously inspected MIME part to a new private path after verifying the exact source again. */
export async function extractSavedMailAttachment(
  sourcePath: string,
  inspection: Extract<MailMimeInspection, { kind: 'verified' }>,
  partIndex: number,
  destination: string,
  signal: AbortSignal,
): Promise<void> {
  const part = inspection.attachments[partIndex];
  if (!part || signal.aborted) throw new Error('mail-attachment-unavailable');
  const before = await stat(sourcePath);
  if (!before.isFile() || before.size > MAX_SOURCE_BYTES) throw new Error('mail-source-size');
  const data = await readFile(sourcePath);
  const after = await stat(sourcePath);
  if (before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs)
    throw new Error('mail-source-changed');
  const frame = unframeEmlx(data);
  if (
    frame.truncated ||
    createHash('sha256').update(frame.rfc822).digest('hex') !== inspection.sourceSha256 ||
    part.locator.start < 0 ||
    part.locator.end > data.length ||
    part.locator.end < part.locator.start
  )
    throw new Error('mail-source-changed');
  const file = await open(destination, 'wx', 0o600);
  const hash = createHash('sha256');
  let size = 0;
  try {
    const stream = Readable.from([data.subarray(part.locator.start, part.locator.end)]).pipe(
      new MailTransferDecoder(part.locator.encoding),
    );
    for await (const chunk of stream) {
      if (signal.aborted) throw new Error('aborted');
      const bytes = chunk as Buffer;
      size += bytes.length;
      if (size > MAX_ATTACHMENT_BYTES) throw new Error('mail-attachment-too-large');
      let offset = 0;
      while (offset < bytes.length) {
        const written = await file.write(bytes, offset, bytes.length - offset);
        if (written.bytesWritten <= 0) throw new Error('mail-attachment-write');
        offset += written.bytesWritten;
      }
      hash.update(bytes);
    }
    if (size !== part.size || hash.digest('hex') !== part.sha256) throw new Error('mail-attachment-changed');
    await file.sync();
  } catch (error) {
    await file.close();
    await unlink(destination).catch(() => {});
    throw error;
  }
  await file.close();
}
