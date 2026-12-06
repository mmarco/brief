/** Bounded-memory MIME indexing: bodies stay in the original file until a file job copies them. */
import { createReadStream } from 'node:fs';
import { open, lstat, realpath } from 'node:fs/promises';
import { relative, resolve, sep, join, dirname } from 'node:path';
import type { Database } from 'better-sqlite3';
import { requireSource, type AppleMailAttachment } from '../../source/contract';
import { parseParams } from './emlx';
export interface MailHeader {
  name: string;
  value: string;
}
export interface MimeIndex {
  headers: MailHeader[];
  attachments: AppleMailAttachment[];
  coverage: 'complete' | 'unknown';
  partial: boolean;
  encrypted: boolean;
}
export async function safeMailSourcePath(root: string, path: string): Promise<string> {
  requireSource(
    path.length > 0 && !path.includes('\\') && !path.split('/').some((p) => !p || p === '.' || p === '..'),
    'unsafe-mail-source-path',
  );
  const base = await realpath(root);
  const target = resolve(base, path);
  requireSource(target.startsWith(base + sep), 'unsafe-mail-source-path');
  let cursor = base;
  for (const part of path.split('/')) {
    cursor = join(cursor, part);
    requireSource(!(await lstat(cursor)).isSymbolicLink(), 'unsafe-mail-source-symlink');
  }
  return target;
}
export async function mailFileFingerprint(path: string): Promise<string> {
  const s = await lstat(path, { bigint: true });
  requireSource(s.isFile() && !s.isSymbolicLink(), 'unsafe-mail-source-file');
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].map(String).join(':');
}
/** Prefix is capped while the byte range spans arbitrarily long binary/base64 lines. */
async function* lines(
  path: string,
  start: number,
  end: number,
  signal: AbortSignal,
): AsyncIterable<{
  start: number;
  end: number;
  prefix: Buffer;
  length: number;
}> {
  if (end <= start) return;
  let offset = start,
    lineStart = start,
    prefix = Buffer.alloc(0);
  for await (const chunk of createReadStream(path, { start, end: end - 1, highWaterMark: 65536, signal })) {
    const b = chunk as Buffer;
    let at = 0;
    while (at < b.length) {
      const nl = b.indexOf(10, at);
      const next = nl < 0 ? b.length : nl + 1;
      if (prefix.length < 8192)
        prefix = Buffer.concat([prefix, b.subarray(at, Math.min(next, at + 8192 - prefix.length))]);
      offset += next - at;
      at = next;
      if (nl >= 0) {
        yield { start: lineStart, end: offset, prefix, length: offset - lineStart };
        lineStart = offset;
        prefix = Buffer.alloc(0);
      }
    }
  }
  if (offset > lineStart) yield { start: lineStart, end: offset, prefix, length: offset - lineStart };
}
async function readHeaders(
  path: string,
  start: number,
  end: number,
  signal: AbortSignal,
): Promise<{
  headers: MailHeader[];
  bodyStart: number;
}> {
  const raw: string[] = [];
  let bytes = 0;
  for await (const line of lines(path, start, end, signal)) {
    bytes += line.length;
    requireSource(bytes <= 1024 * 1024 && line.length <= 8192, 'mail-mime-header-limit');
    const text = line.prefix.toString('latin1').replace(/\r?\n$/, '');
    if (!text) return { headers: unfold(raw), bodyStart: line.end };
    raw.push(text);
  }
  return { headers: unfold(raw), bodyStart: end };
}
function unfold(lines: string[]): MailHeader[] {
  const out: MailHeader[] = [];
  for (const line of lines) {
    if (/^[ \t]/.test(line)) {
      const prior = out.at(-1);
      if (prior) prior.value += ' ' + line.trim();
      continue;
    }
    const i = line.indexOf(':');
    if (i > 0) out.push({ name: line.slice(0, i), value: line.slice(i + 1).trim() });
  }
  return out;
}
const value = (h: MailHeader[], name: string) => h.find((x) => x.name.toLowerCase() === name)?.value ?? '';
const token = (s: string) => s.split(';')[0]!.trim().toLowerCase();
const params = (s: string) => parseParams(s.includes(';') ? s.slice(s.indexOf(';') + 1) : '');
/** Match the legacy stale-length recovery without retaining the whole message. */
async function frameEnd(
  file: Awaited<ReturnType<typeof open>>,
  start: number,
  size: number,
  declared: number,
): Promise<number> {
  if (declared >= size) return size;
  const probe = Buffer.alloc(Math.min(1024, size - declared));
  await file.read(probe, 0, probe.length, declared);
  if (/^[ \t\r\n]*(?:<\?xml|<plist|bplist00)/.test(probe.toString('latin1'))) return declared;
  const markers = ['<?xml', '<plist', 'bplist00'];
  const positions = [-1, -1, -1];
  let end = size;
  while (end > start) {
    const from = Math.max(start, end - 65536);
    const bytes = Buffer.alloc(end - from);
    await file.read(bytes, 0, bytes.length, from);
    markers.forEach((m, i) => {
      if (positions[i] === -1) {
        const found = bytes.lastIndexOf(m);
        if (found >= 0) positions[i] = from + found;
      }
    });
    if (positions[0] !== -1 || from === start) break;
    end = from + 8;
  }
  return positions.find((p) => p > start) ?? size;
}
export async function indexMailMime(
  root: string,
  relativePath: string,
  partial: boolean,
  signal: AbortSignal,
): Promise<MimeIndex> {
  const path = await safeMailSourcePath(root, relativePath),
    fp = await mailFileFingerprint(path);
  const file = await open(path, 'r');
  let start: number,
    end: number,
    truncated = false;
  try {
    const s = await file.stat();
    const b = Buffer.alloc(128);
    const r = await file.read(b, 0, b.length, 0);
    const nl = b.subarray(0, r.bytesRead).indexOf(10);
    requireSource(nl >= 0, 'mail-emlx-frame');
    const line = b.subarray(0, nl).toString('latin1');
    requireSource(/^\d+[ \t]*\r?$/.test(line), 'mail-emlx-frame');
    const length = Number(line.trim());
    requireSource(Number.isSafeInteger(length) && length >= 0, 'mail-emlx-frame');
    start = nl + 1;
    end = Math.min(s.size, start + length);
    truncated = start + length > s.size;
    if (!truncated) end = await frameEnd(file, start, s.size, start + length);
  } finally {
    await file.close();
  }
  const result: MimeIndex = {
    headers: [],
    attachments: [],
    coverage: partial || truncated ? 'unknown' : 'complete',
    partial: partial || truncated,
    encrypted: false,
  };
  let partCount = 0;
  async function visit(from: number, to: number, key: string, depth: number): Promise<void> {
    requireSource(depth <= 30 && ++partCount <= 10000, 'mail-mime-structure-limit');
    const { headers, bodyStart } = await readHeaders(path, from, to, signal);
    if (key === '1') result.headers = headers;
    const ct = value(headers, 'content-type') || 'text/plain',
      type = token(ct);
    const disposition = value(headers, 'content-disposition');
    const cd = token(disposition);
    const cp = params(ct),
      dp = params(disposition);
    if (type === 'multipart/encrypted' || type === 'application/pkcs7-mime' || type === 'application/x-pkcs7-mime')
      result.encrypted = true;
    if (type.startsWith('multipart/') && cd !== 'attachment') {
      const boundary = cp.get('boundary');
      requireSource(boundary && boundary.length <= 200, 'mail-mime-boundary');
      let childStart: number | null = null,
        index = 0,
        closed = false;
      for await (const line of lines(path, bodyStart, to, signal)) {
        if (line.length > boundary.length + 8) continue;
        const text = line.prefix.toString('latin1').trimEnd();
        if (text !== '--' + boundary && text !== '--' + boundary + '--') continue;
        if (childStart !== null) {
          let childEnd = line.start;
          const f = await open(path, 'r');
          try {
            const tail = Buffer.alloc(2);
            if (childEnd >= 2) {
              await f.read(tail, 0, 2, childEnd - 2);
              if (tail[1] === 10) childEnd -= tail[0] === 13 ? 2 : 1;
            }
          } finally {
            await f.close();
          }
          await visit(childStart, Math.max(childStart, childEnd), key + '.' + ++index, depth + 1);
        }
        if (text === '--' + boundary + '--') {
          closed = true;
          childStart = null;
          break;
        }
        childStart = line.end;
      }
      if (!closed) {
        result.coverage = 'unknown';
        result.partial = true;
        if (childStart !== null) await visit(childStart, to, key + '.' + ++index, depth + 1);
      }
      return;
    }
    const filename = dp.get('filename') ?? cp.get('name') ?? '';
    const isBody = cd !== 'attachment' && !filename && (type === 'text/plain' || type === 'text/html');
    const encoding = value(headers, 'content-transfer-encoding').trim().toLowerCase() || 'binary';
    result.attachments.push({
      partKey: key,
      filename,
      mimeType: type,
      disposition: cd || null,
      contentId: value(headers, 'content-id') || null,
      size:
        dp.has('size') && /^\d+$/.test(dp.get('size')!) && Number.isSafeInteger(Number(dp.get('size')))
          ? Number(dp.get('size'))
          : null,
      bodyFormat: isBody ? (type === 'text/html' ? 'html' : 'text') : null,
      charset: cp.get('charset') ?? null,
      locator:
        bodyStart <= to && !truncated && !(partial && bodyStart === to)
          ? { path: relativePath, start: bodyStart, end: to, encoding, fingerprint: fp }
          : null,
    });
  }
  await visit(start!, end!, '1', 0);
  requireSource((await mailFileFingerprint(path)) === fp, 'mail-source-file-changed');
  // Preserve HTML preference without turning unselected body alternatives into user attachments.
  const selected =
    result.attachments.find((a) => a.bodyFormat === 'html') ?? result.attachments.find((a) => a.bodyFormat === 'text');
  result.attachments = result.attachments.filter((a) => a.bodyFormat === null || a === selected);
  return result;
}
/** Live V10 layout verified: attachments.message is ROWID, attachment_id is the MIME part path. */
export async function addSeparateMailFiles(
  db: Database,
  root: string,
  emlxPath: string,
  rowid: number,
  index: MimeIndex,
): Promise<void> {
  const rows = db
    .prepare('SELECT attachment_id,name FROM attachments WHERE message=? ORDER BY attachment_id')
    .all(rowid) as {
    attachment_id: string | null;
    name: string | null;
  }[];
  const marker = emlxPath.replaceAll('\\', '/').lastIndexOf('/Data/');
  requireSource(marker >= 0, 'mail-attachment-layout-unavailable');
  const bases = [emlxPath.slice(0, marker + 5), dirname(dirname(emlxPath))];
  for (const row of rows) {
    if (!row.attachment_id || !/^\d+(\.\d+)*$/.test(row.attachment_id) || !row.name) {
      index.coverage = 'unknown';
      continue;
    }
    requireSource(!/[\\/\x00]/.test(row.name) && row.name !== '.' && row.name !== '..', 'unsafe-mail-attachment-name');
    // Apple's top-level multipart child 2 corresponds to our root-qualified MIME key 1.2.
    const part = index.attachments.find(
      (a) => a.partKey === '1.' + row.attachment_id || a.partKey === row.attachment_id,
    );
    if (!part) {
      index.coverage = 'unknown';
      continue;
    }
    const found = new Map<string, AppleMailAttachment['locator']>();
    for (const base of new Set(bases))
      try {
        const partDirectory = join(base, 'Attachments', String(rowid), row.attachment_id);
        const candidate = join(partDirectory, row.name);
        requireSource(dirname(candidate) === partDirectory, 'unsafe-mail-attachment-name');
        const rel = relative(root, candidate).replaceAll('\\', '/');
        const path = await safeMailSourcePath(root, rel);
        const stat = await lstat(path);
        found.set(path, {
          path: rel,
          start: 0,
          end: stat.size,
          encoding: 'binary',
          fingerprint: await mailFileFingerprint(path),
        });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
    requireSource(found.size <= 1, 'mail-attachment-association-ambiguous');
    if (found.size) {
      part.locator = [...found.values()][0]!;
      part.size = part.locator!.end;
    }
  }
}
