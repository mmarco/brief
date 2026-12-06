/**
 * The file-system calls an Obsidian check may make (add-obsidian-source D93,
 * source-sync "read-only acquisition boundary"): list, stat, open read-only,
 * read and close. Nothing here can write, rename, create or delete; tests pass
 * a spy of this shape to prove the connector never asks for more.
 */
import * as fs from 'node:fs';
import { windowsFileNeedsRecall } from '../../shared/node/fileIdentity';

export interface ObsidianFs {
  readdirSync(path: string): string[];
  lstatSync(path: string, options: { bigint: true }): fs.BigIntStats;
  openSync(path: string, flags: number): number;
  fstatSync(fd: number, options: { bigint: true }): fs.BigIntStats;
  readSync(fd: number, buffer: Uint8Array, offset: number, length: number, position: number | null): number;
  closeSync(fd: number): void;
  /** Test-only filesystem implementations may supply their own placeholder facts. */
  isDataless?(path: string, stat: fs.BigIntStats): boolean;
}

export const nodeObsidianFs: ObsidianFs = {
  readdirSync: (path) => fs.readdirSync(path),
  lstatSync: (path, options) => fs.lstatSync(path, options),
  openSync: (path, flags) => fs.openSync(path, flags),
  fstatSync: (fd, options) => fs.fstatSync(fd, options),
  readSync: (fd, buffer, offset, length, position) => fs.readSync(fd, buffer, offset, length, position),
  closeSync: (fd) => fs.closeSync(fd),
};

/** Read-only, and never through a symbolic link at the last component. */
export const READ_FLAGS = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW;

/** A file-system error's code, if it has one. */
export function fsErrorCode(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
}

/** Both the walk and its pre-open recheck use the same platform facts. */
export function isDatalessFile(port: ObsidianFs, path: string, stat: fs.BigIntStats): boolean {
  if (port.isDataless) return port.isDataless(path, stat);
  return process.platform === 'win32' ? windowsFileNeedsRecall(path) : stat.size > 0n && stat.blocks === 0n;
}
