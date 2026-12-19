import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, type FileHandle } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute, join, parse, resolve, sep, toNamespacedPath } from 'node:path';

/** Physical identifiers remain text through persistence and worker messages. */
export interface FileIdentity {
  readonly platform: NodeJS.Platform;
  readonly volume: string;
  readonly file: string;
  readonly nodeDevice: string;
  readonly nodeInode: string;
  readonly size: number;
  readonly mtimeNs: string;
}
interface WindowsFacts {
  volume: string;
  file: string;
  finalPath: string;
  requestedPath?: string;
  attributes: number;
}
interface WindowsFactsPort {
  inspectFd(fd: number): WindowsFacts;
  inspectPath(path: string): WindowsFacts;
}
let windowsPort: WindowsFactsPort | undefined;
function nativeFacts(): WindowsFactsPort {
  return (windowsPort ??= createRequire(import.meta.url)('brief-windows-file-facts') as WindowsFactsPort);
}
function refuse(): never {
  throw Object.assign(new Error('File containment or identity could not be verified'), { code: 'file-unverified' });
}
function requireFact(value: unknown): asserts value {
  if (!value) refuse();
}
function normalizedWindowsPath(path: string): string {
  return path
    .replace(/^\\\\\?\\/, '')
    .replaceAll('/', '\\')
    .toLowerCase();
}
function checkedWindowsPath(path: string): WindowsFacts {
  // The native Win32 open needs an extended-length path for nested private files.
  const facts = nativeFacts().inspectPath(toNamespacedPath(path));
  requireFact(
    !(facts.attributes & 0x400) &&
      facts.requestedPath &&
      normalizedWindowsPath(facts.finalPath) === normalizedWindowsPath(facts.requestedPath),
  );
  return facts;
}
function samePhysical(a: WindowsFacts, b: WindowsFacts): boolean {
  return a.volume === b.volume && a.file === b.file;
}
function sameStat(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs;
}
export function sameFileIdentity(a: FileIdentity, b: FileIdentity): boolean {
  return (
    a.platform === b.platform &&
    a.volume === b.volume &&
    a.file === b.file &&
    a.nodeDevice === b.nodeDevice &&
    a.nodeInode === b.nodeInode &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs
  );
}
/** Caller owns close; no stream or byte is read until every opened-handle fact is checked. */
export async function openContainedFile({
  root,
  relativePath,
  expectedIdentity,
}: {
  root: string;
  relativePath: string;
  expectedIdentity?: FileIdentity;
}): Promise<{ file: FileHandle; identity: FileIdentity }> {
  let file: FileHandle | undefined;
  try {
    const parts = relativePath.split('/');
    requireFact(
      isAbsolute(root) &&
        parts.length &&
        !relativePath.includes('\\') &&
        !relativePath.includes(':') &&
        parts.every((part) => part !== '' && part !== '.' && part !== '..'),
    );
    if (process.platform === 'win32') requireFact(/^[a-zA-Z]:[\\/]/.test(root) && !root.slice(2).includes(':'));
    const base = resolve(root),
      path = resolve(base, ...parts);
    requireFact(path.startsWith(base.endsWith(sep) ? base : base + sep));
    // Inspect every ancestor, including those above the declared root: a junction in a parent is also forbidden.
    const drive = parse(base).root;
    const components = base.slice(drive.length).split(sep).filter(Boolean).concat(parts);
    const beforeAncestors: Array<{ path: string; stat: BigIntStats; native?: WindowsFacts }> = [];
    let cursor = drive;
    for (const part of components) {
      cursor = join(cursor, part);
      const stat = await lstat(cursor, { bigint: true });
      requireFact(!stat.isSymbolicLink());
      const facts = process.platform === 'win32' ? checkedWindowsPath(cursor) : undefined;
      beforeAncestors.push({ path: cursor, stat, ...(facts ? { native: facts } : {}) });
    }
    const before = beforeAncestors.at(-1)!;
    requireFact(before.stat.isFile() && before.stat.size <= BigInt(Number.MAX_SAFE_INTEGER));
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const info = await file.stat({ bigint: true });
    requireFact(info.isFile() && sameStat(info, before.stat));
    const held = process.platform === 'win32' ? nativeFacts().inspectFd(file.fd) : undefined;
    if (held)
      requireFact(
        before.native &&
          samePhysical(held, before.native) &&
          normalizedWindowsPath(held.finalPath) === normalizedWindowsPath(before.native.finalPath),
      );
    for (let i = 0; i < beforeAncestors.length; i++) {
      const original = beforeAncestors[i]!;
      const after = await lstat(original.path, { bigint: true });
      requireFact(!after.isSymbolicLink() && after.dev === original.stat.dev && after.ino === original.stat.ino);
      if (i === beforeAncestors.length - 1) requireFact(sameStat(after, info));
      if (original.native) {
        const checked = checkedWindowsPath(original.path);
        requireFact(
          samePhysical(checked, original.native) &&
            normalizedWindowsPath(checked.finalPath) === normalizedWindowsPath(original.native.finalPath),
        );
      }
    }
    const identity: FileIdentity = Object.freeze({
      platform: process.platform,
      volume: held?.volume ?? String(info.dev),
      file: held?.file ?? String(info.ino),
      nodeDevice: String(info.dev),
      nodeInode: String(info.ino),
      size: Number(info.size),
      mtimeNs: String(info.mtimeNs),
    });
    requireFact(!expectedIdentity || sameFileIdentity(identity, expectedIdentity));
    return { file, identity };
  } catch {
    await file?.close().catch(() => undefined);
    return refuse();
  }
}

/** Legacy file owners carry uint64 inodes; reject an extended ID that cannot be represented exactly. */
export function nativeIdSupportsNodeInode(fileId: string, inode: bigint): boolean {
  return (
    /^[a-f0-9]{32}$/.test(fileId) &&
    fileId.slice(16) === '0'.repeat(16) &&
    Buffer.from(fileId, 'hex').readBigUInt64LE(0) === inode
  );
}
export function verifyWindowsStatIdentity(stat: BigIntStats, target: string | number): void {
  const facts = typeof target === 'number' ? nativeFacts().inspectFd(target) : nativeFacts().inspectPath(target);
  requireFact(nativeIdSupportsNodeInode(facts.file, stat.ino));
}

/** Metadata-only native inspection: never open a cloud placeholder for its bytes. */
export function windowsFileNeedsRecall(path: string): boolean {
  return windowsAttributesNeedRecall(nativeFacts().inspectPath(path).attributes);
}
export function windowsAttributesNeedRecall(attributes: number): boolean {
  // OFFLINE, RECALL_ON_OPEN, RECALL_ON_DATA_ACCESS. Zero blocks is normal on NTFS.
  return (attributes & (0x1000 | 0x40000 | 0x400000)) !== 0;
}
