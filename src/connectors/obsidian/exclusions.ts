/**
 * Obsidian's Excluded files setting (add-obsidian-source D102). `.obsidian/app.json`
 * is the only file inside `.obsidian/` Brief opens: read-only, never through a
 * symbolic link, at most 1 MiB. Matching belongs to the grammar owner
 * (compileExclusions in src/shared/web/obsidianMarkdown.ts).
 */
import { join } from 'node:path';
import { fsErrorCode, READ_FLAGS, type ObsidianFs } from './fs';

export const MAX_APP_JSON = 1024 * 1024;

export type ExcludedFilesRead =
  /** The setting as written now; a missing key means no exclusions. */
  | { state: 'ok'; filters: string[] }
  /** No settings file: no exclusions. */
  | { state: 'missing' }
  /** The file exists but could not be read or parsed (Obsidian rewrites it): keep the last list. */
  | { state: 'failed' };

export function readExcludedFiles(root: string, fs: ObsidianFs): ExcludedFilesRead {
  const dir = join(root, '.obsidian');
  const path = join(dir, 'app.json');
  let fd: number | undefined;
  try {
    const folder = fs.lstatSync(dir, { bigint: true });
    if (!folder.isDirectory()) return { state: 'failed' };
    const before = fs.lstatSync(path, { bigint: true });
    if (!before.isFile() || before.size > BigInt(MAX_APP_JSON)) return { state: 'failed' };
    fd = fs.openSync(path, READ_FLAGS);
    const size = Number(fs.fstatSync(fd, { bigint: true }).size);
    if (size > MAX_APP_JSON) return { state: 'failed' };
    const buffer = new Uint8Array(size);
    let read = 0;
    while (read < size) {
      const n = fs.readSync(fd, buffer, read, size - read, read);
      if (n === 0) break;
      read += n;
    }
    const json = JSON.parse(new TextDecoder('utf-8').decode(buffer.subarray(0, read))) as unknown;
    if (json === null || typeof json !== 'object' || Array.isArray(json)) return { state: 'failed' };
    const filters = (json as Record<string, unknown>).userIgnoreFilters;
    if (filters === undefined || filters === null) return { state: 'ok', filters: [] };
    if (!Array.isArray(filters)) return { state: 'failed' };
    return { state: 'ok', filters: filters.filter((f): f is string => typeof f === 'string') };
  } catch (error) {
    return fsErrorCode(error) === 'ENOENT' ? { state: 'missing' } : { state: 'failed' };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
