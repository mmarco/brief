/**
 * Read one note safely (add-obsidian-source D95 step 3): stat, open read-only
 * without following a link, read, stat again, and give up on this check if
 * anything moved. A cloud placeholder is never opened (opening would make
 * macOS download it), and a note over the source envelope budget is never read.
 */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fsErrorCode, isDatalessFile, READ_FLAGS, type ObsidianFs } from './fs';
import type { WalkEntry } from './walk';

/** The source envelope budget a note may use (CLAUDE.md, "mail-body-envelope-limit"). */
export const NOTE_ENVELOPE_LIMIT = 32 * 1024 * 1024;

export type NoteRead =
  | { state: 'ok'; text: string; sha256: string }
  /** The file changed while it was read; retried on the next check. */
  | { state: 'changed' }
  | { state: 'not-downloaded' }
  | { state: 'over-limit' }
  | { state: 'unreadable'; code: string };

const identity = (s: { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint }): string =>
  `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;

export function readNote(root: string, entry: WalkEntry, fs: ObsidianFs): NoteRead {
  if (entry.dataless) return { state: 'not-downloaded' };
  if (entry.size > NOTE_ENVELOPE_LIMIT) return { state: 'over-limit' };
  const path = join(root, entry.fsPath);
  const walked = `${entry.device}:${entry.inode}:${entry.size}:${entry.mtimeNs}:${entry.ctimeNs}`;
  let fd: number | undefined;
  try {
    const before = fs.lstatSync(path, { bigint: true });
    if (!before.isFile() || identity(before) !== walked) return { state: 'changed' };
    if (isDatalessFile(fs, path, before)) return { state: 'not-downloaded' };
    fd = fs.openSync(path, READ_FLAGS);
    const opened = fs.fstatSync(fd, { bigint: true });
    if (identity(opened) !== walked) return { state: 'changed' };
    const size = Number(opened.size);
    if (size > NOTE_ENVELOPE_LIMIT) return { state: 'over-limit' };
    // One byte past the size: a file that grew while being read is caught.
    const buffer = new Uint8Array(size + 1);
    let read = 0;
    while (read < buffer.length) {
      const n = fs.readSync(fd, buffer, read, buffer.length - read, read);
      if (n === 0) break;
      read += n;
    }
    const after = fs.fstatSync(fd, { bigint: true });
    if (read !== size || identity(after) !== walked) return { state: 'changed' };
    const bytes = buffer.subarray(0, size);
    return {
      state: 'ok',
      text: new TextDecoder('utf-8').decode(bytes),
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  } catch (error) {
    const code = fsErrorCode(error) ?? 'read-failed';
    // Gone or replaced since the walk: the next check sees what is there.
    if (code === 'ENOENT' || code === 'ELOOP') return { state: 'changed' };
    return { state: 'unreadable', code };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** Hash a file's bytes without keeping them, for a move matched by content (D99). */
export function hashFile(root: string, entry: WalkEntry, fs: ObsidianFs): string | null {
  const read = readNote(root, entry, fs);
  return read.state === 'ok' ? read.sha256 : null;
}
