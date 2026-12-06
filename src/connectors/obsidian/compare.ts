/**
 * Compare a walk with the stored file list (add-obsidian-source D95 step 2):
 * a file is read again only when it is new or its inode, size, modification
 * time or change time differ. ctime counts because tools can restore mtime
 * (`rsync -t`), never ctime.
 */
import type { WalkEntry } from './walk';

/** What the stored file list holds for a path (obsidian_files). */
export interface StoredFile {
  path: string;
  kind: 'note' | 'file';
  inode: string;
  size: number;
  mtimeNs: string;
  ctimeNs: string;
  sha256: string | null;
  state: 'ok' | 'unreadable' | 'not-downloaded' | 'over-limit';
  excluded: boolean;
  /** The note's minted native key, when the path maps to a record. */
  nativeKey: string | null;
}

export interface Comparison {
  added: WalkEntry[];
  changed: Array<{ entry: WalkEntry; stored: StoredFile }>;
  unchanged: Array<{ entry: WalkEntry; stored: StoredFile }>;
  /** Stored paths the walk did not see: removed, or one side of a move. */
  missing: StoredFile[];
}

export const sameStat = (entry: WalkEntry, stored: StoredFile): boolean =>
  entry.inode === stored.inode &&
  entry.size === stored.size &&
  entry.mtimeNs === stored.mtimeNs &&
  entry.ctimeNs === stored.ctimeNs;

/** One pass over the walk against a Map of the stored list; nothing is read. */
export function compareWalk(entries: readonly WalkEntry[], stored: ReadonlyMap<string, StoredFile>): Comparison {
  const seen = new Set<string>();
  const result: Comparison = { added: [], changed: [], unchanged: [], missing: [] };
  for (const entry of entries) {
    seen.add(entry.path);
    const old = stored.get(entry.path);
    if (!old) result.added.push(entry);
    else if (sameStat(entry, old)) result.unchanged.push({ entry, stored: old });
    else result.changed.push({ entry, stored: old });
  }
  for (const [path, old] of stored) if (!seen.has(path)) result.missing.push(old);
  return result;
}
