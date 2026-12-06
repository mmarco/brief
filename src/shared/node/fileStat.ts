import { lstat, type FileHandle } from 'node:fs/promises';
import type { BigIntStats, Stats } from 'node:fs';
import { verifyWindowsStatIdentity } from './fileIdentity';
import { fileNodeId, type FileNodeId } from './fileNodeId';
export type FileStats = Omit<Stats, 'dev' | 'ino'> & { dev: FileNodeId; ino: FileNodeId };
function milliseconds(ns: bigint): number {
  return Number(ns / 1_000_000_000n) * 1000 + Number(ns % 1_000_000_000n) / 1e6;
}
function fromBigInt(stat: BigIntStats, target: string | number): FileStats {
  verifyWindowsStatIdentity(stat, target);
  if (stat.size > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('file-unverified');
  return {
    dev: fileNodeId(stat.dev),
    ino: fileNodeId(stat.ino),
    mode: Number(stat.mode),
    nlink: Number(stat.nlink),
    uid: Number(stat.uid),
    gid: Number(stat.gid),
    rdev: Number(stat.rdev),
    size: Number(stat.size),
    blksize: Number(stat.blksize),
    blocks: Number(stat.blocks),
    atimeMs: milliseconds(stat.atimeNs),
    mtimeMs: milliseconds(stat.mtimeNs),
    ctimeMs: milliseconds(stat.ctimeNs),
    birthtimeMs: milliseconds(stat.birthtimeNs),
    atime: stat.atime,
    mtime: stat.mtime,
    ctime: stat.ctime,
    birthtime: stat.birthtime,
    isFile: () => stat.isFile(),
    isDirectory: () => stat.isDirectory(),
    isBlockDevice: () => stat.isBlockDevice(),
    isCharacterDevice: () => stat.isCharacterDevice(),
    isSymbolicLink: () => stat.isSymbolicLink(),
    isFIFO: () => stat.isFIFO(),
    isSocket: () => stat.isSocket(),
  };
}
/** Windows IDs are read as bigint once; other platforms retain the original Stats and syscall. */
export async function lstatFile(path: string): Promise<FileStats> {
  return process.platform === 'win32' ? fromBigInt(await lstat(path, { bigint: true }), path) : lstat(path);
}
export async function statFile(file: FileHandle): Promise<FileStats> {
  return process.platform === 'win32' ? fromBigInt(await file.stat({ bigint: true }), file.fd) : file.stat();
}
