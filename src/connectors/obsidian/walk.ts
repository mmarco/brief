/**
 * The stat-only walk of a vault (add-obsidian-source D95 step 1): every
 * non-hidden file, sorted by name, never through a symbolic link, never read.
 */
import { join } from 'node:path';
import { fsErrorCode, isDatalessFile, type ObsidianFs } from './fs';

export interface WalkEntry {
  /** Vault-relative, NFC, `/`-separated: what Brief stores. */
  path: string;
  /** Vault-relative, as the folder listing spelled it: what Brief opens. */
  fsPath: string;
  device: string;
  inode: string;
  size: number;
  mtimeNs: string;
  ctimeNs: string;
  mtimeMs: number;
  birthtimeMs: number;
  /**
   * A cloud placeholder whose bytes are not local. Windows uses native offline/recall attributes; on Mac: `size > 0` with no
   * allocated blocks. Node exposes no `st_flags`, so this is the heuristic
   * (gstack-shortcut(dec-obsidian-dataless-blocks)); such a file is never opened.
   */
  dataless: boolean;
}

export interface WalkResult {
  entries: WalkEntry[];
  /** Every folder was listed. A folder macOS refused, or one that vanished mid-walk, makes it partial. */
  complete: boolean;
  /** A folder listing was refused for permission (EPERM, EACCES). */
  blocked: boolean;
  /**
   * The folders below the root that the disk did not list, with the error code (make-source-imports-resilient 15.5). A
   * folder that went during the walk (ENOENT, ENOTDIR) is not here: the next check sees what is there.
   */
  failedFolders: Array<{ path: string; code: string }>;
  /** The folders below the root that were listed, vault-relative and NFC. */
  listedFolders: Set<string>;
}

export interface WalkOptions {
  /** A folder that the walk does not list now (a set-aside folder that is not due). The walk is then partial. */
  skipFolder?: (path: string) => boolean;
}

const hidden = (name: string): boolean => name.startsWith('.');

/**
 * Walk the vault at `root`. The root itself must be listable: its errors
 * propagate, so the caller can tell a missing vault from a blocked one.
 */
export function walkVault(root: string, fs: ObsidianFs, options: WalkOptions = {}): WalkResult {
  const entries: WalkEntry[] = [];
  const failedFolders: WalkResult['failedFolders'] = [];
  const listedFolders = new Set<string>();
  let complete = true;
  let blocked = false;
  const visit = (relFs: string, relNfc: string, isRoot: boolean): void => {
    let names: string[];
    try {
      names = fs.readdirSync(relFs ? join(root, relFs) : root);
    } catch (error) {
      if (isRoot) throw error;
      complete = false;
      const code = fsErrorCode(error);
      if (code === 'EPERM' || code === 'EACCES') blocked = true;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') failedFolders.push({ path: relNfc, code: code ?? 'read-failed' });
      return;
    }
    if (!isRoot) listedFolders.add(relNfc);
    for (const name of [...names].sort()) {
      if (hidden(name)) continue;
      const childFs = relFs ? `${relFs}/${name}` : name;
      const childNfc = relNfc ? `${relNfc}/${name.normalize('NFC')}` : name.normalize('NFC');
      let stat;
      try {
        stat = fs.lstatSync(join(root, childFs), { bigint: true });
      } catch {
        complete = false;
        continue;
      }
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        if (options.skipFolder?.(childNfc)) complete = false;
        else visit(childFs, childNfc, false);
        continue;
      }
      if (!stat.isFile()) continue;
      let dataless: boolean;
      try {
        dataless = isDatalessFile(fs, join(root, childFs), stat);
      } catch (error) {
        complete = false;
        const code = fsErrorCode(error);
        if (code === 'EPERM' || code === 'EACCES') blocked = true;
        continue;
      }
      entries.push({
        path: childNfc,
        fsPath: childFs,
        device: String(stat.dev),
        inode: String(stat.ino),
        size: Number(stat.size),
        mtimeNs: String(stat.mtimeNs),
        ctimeNs: String(stat.ctimeNs),
        mtimeMs: Number(stat.mtimeMs),
        birthtimeMs: Number(stat.birthtimeMs),
        dataless,
      });
    }
  };
  visit('', '', true);
  return { entries, complete, blocked, failedFolders, listedFolders };
}

/** Whether a path names a note: a `.md` file (any case). */
export const isNotePath = (path: string): boolean => /\.md$/i.test(path);
