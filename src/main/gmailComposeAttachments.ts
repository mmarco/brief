/**
 * One composer's attachments (add-gmail-compose D7, R25, R29, R32), held in
 * main: the window sees each attachment's minted id, name and size, never a
 * path.
 *
 *   • Picked files are added in order while the total, the draft's own parts
 *     included, stays within MAX_ATTACHMENT_BYTES; the rest are refused, and
 *     a file that cannot be read is counted apart. Before every save that
 *     passes paths each picked file is read again: one grown past the limit
 *     or gone refuses the save before any Gmail call.
 *   • Parts the Gmail draft holds (a Forward's original files, an edited
 *     draft's) are listed as `forwarded` and kept by passing no paths. gog's
 *     `--attach` replaces the whole set, so once the user changes it each
 *     such part is re-attached from Brief's verified copy; a change that
 *     would keep a part with no copy is refused and the set stays as it was.
 *   • `reconcile` takes the set Gmail reports for a draft whose set Brief has
 *     not changed, keeping the ids of the parts it already listed.
 *   • A save asks `plan()` for its `attachPaths` (undefined while unchanged)
 *     and reports `written(version)` once Gmail took them.
 */
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { MAX_ATTACHMENT_BYTES, type ComposeAttachment, type ComposeErrorCode } from '../shared/web/gmailCompose';

/** Brief's verified copy of a part the Gmail draft holds; undefined when there is none. */
export type CopyOf = (part: { name: string; size: number }) => Promise<string | undefined>;

/** A file in the draft as Gmail or the held message lists it. */
export interface DraftPart {
  filename: string;
  size: number;
}

/** What the next save passes: `attachPaths` undefined keeps the draft's set. */
export type AttachmentPlan =
  | { attachPaths: string[] | undefined; version: number }
  | { refused: Extract<ComposeErrorCode, 'helper-unavailable' | 'attachments-too-large' | 'attachments-invalid'> };

interface Entry extends ComposeAttachment {
  /** The picked file, or a draft part's verified copy once a change needed it. */
  path: string | undefined;
}

export class ComposeAttachments {
  private entries: Entry[] = [];
  /** Bumped on every change; the set Gmail holds is `written`. */
  private version = 0;
  private writtenVersion = 0;
  private readonly copyOf: CopyOf;
  private readonly fileSize: (path: string) => number;

  constructor(deps: { copyOf: CopyOf; fileSize: (path: string) => number }) {
    this.copyOf = deps.copyOf;
    this.fileSize = deps.fileSize;
  }

  list(): ComposeAttachment[] {
    return this.entries.map(({ attachmentId, name, size, forwarded }) => ({ attachmentId, name, size, forwarded }));
  }

  /** The set differs from the one the Gmail draft holds. */
  get changed(): boolean {
    return this.version !== this.writtenVersion;
  }

  /** The parts the draft holds when the composer opens (a Forward's original files, an edited draft's). */
  setDraftParts(parts: readonly DraftPart[]): void {
    this.entries = parts.map((p) => entry(p.filename, p.size, true, undefined));
  }

  /**
   * The set Gmail reports for the draft. Taken only while Brief has not changed it (a pending change replaces
   * Gmail's set at its save); a part matching a listed one by name and size keeps that one's id. True when taken.
   */
  reconcile(parts: readonly DraftPart[]): boolean {
    if (this.changed) return false;
    const listed = this.entries.filter((e) => e.forwarded);
    const forwarded = parts.map((p) => {
      const i = listed.findIndex((e) => e.name === p.filename && e.size === p.size);
      const [kept] = i >= 0 ? listed.splice(i, 1) : [];
      return kept ?? entry(p.filename, p.size, true, undefined);
    });
    this.entries = [...forwarded, ...this.entries.filter((e) => !e.forwarded)];
    return true;
  }

  /**
   * Adds the files that fit, in order; 'no-copy' when the change would keep a draft part with no copy, 'stale'
   * (nothing added) when `admit` says the composer stopped taking changes while the copies were found.
   */
  async add(
    paths: readonly string[],
    admit: () => boolean = () => true,
  ): Promise<{ refused: number; unreadable: number } | 'no-copy' | 'stale'> {
    const before = this.entries;
    let total = this.total();
    let refused = 0;
    let unreadable = 0;
    const added: Entry[] = [];
    for (const path of paths) {
      const size = this.sizeOf(path);
      if (size === undefined) {
        unreadable += 1;
        continue;
      }
      if (total + size > MAX_ATTACHMENT_BYTES) {
        refused += 1;
        continue;
      }
      total += size;
      added.push(entry(basename(path), size, false, path));
    }
    if (added.length > 0) {
      const next = [...this.entries, ...added];
      if (!(await this.resolve(next))) return 'no-copy';
      // The set changed while the copies were found (a removal, Gmail's set taken): add to the set as it is now.
      if (this.entries !== before) return this.add(paths, admit);
      if (!admit()) return 'stale';
      this.entries = next;
      this.version += 1;
    }
    return { refused, unreadable };
  }

  /** 'no-copy' when the remaining set would keep a draft part with no copy, 'stale' as for add; the set is then unchanged. */
  async remove(
    attachmentId: string,
    admit: () => boolean = () => true,
  ): Promise<'removed' | 'missing' | 'no-copy' | 'stale'> {
    const before = this.entries;
    const next = this.entries.filter((e) => e.attachmentId !== attachmentId);
    if (next.length === this.entries.length) return 'missing';
    if (!(await this.resolve(next))) return 'no-copy';
    if (this.entries !== before) return this.remove(attachmentId, admit);
    if (!admit()) return 'stale';
    this.entries = next;
    this.version += 1;
    return 'removed';
  }

  /** The next save passes every attachment (Keep as new draft starts a draft without them). */
  rewriteAll(): void {
    if (this.entries.length > 0) this.version += 1;
  }

  /** Each picked file is read again first: its size now, or a refusal before any Gmail call. */
  async plan(): Promise<AttachmentPlan> {
    if (!this.changed) return { attachPaths: undefined, version: this.version };
    const before = this.entries;
    for (const e of this.entries) {
      if (e.forwarded || e.path === undefined) continue;
      const size = this.sizeOf(e.path);
      if (size === undefined) return { refused: 'attachments-invalid' };
      e.size = size;
    }
    if (this.total() > MAX_ATTACHMENT_BYTES) return { refused: 'attachments-too-large' };
    if (!(await this.resolve(before))) return { refused: 'helper-unavailable' };
    // A pick or removal landed while the copies were found: plan the set as it is now.
    if (this.entries !== before) return this.plan();
    return { attachPaths: this.entries.map(resolvedPath), version: this.version };
  }

  /** Gmail holds the set `plan()` gave at `version`. */
  written(version: number): void {
    if (version > this.writtenVersion) this.writtenVersion = version;
  }

  private total(): number {
    return this.entries.reduce((sum, e) => sum + e.size, 0);
  }

  private sizeOf(path: string): number | undefined {
    try {
      return this.fileSize(path);
    } catch {
      return undefined;
    }
  }

  /** Gives every draft part in `entries` its verified copy; false (paths left unset) when one has none. */
  private async resolve(entries: readonly Entry[]): Promise<boolean> {
    const found = await Promise.all(entries.map((e) => e.path ?? this.copyOf({ name: e.name, size: e.size })));
    if (found.some((path) => path === undefined)) return false;
    entries.forEach((e, i) => {
      e.path = found[i];
    });
    return true;
  }
}

function entry(name: string, size: number, forwarded: boolean, path: string | undefined): Entry {
  return { attachmentId: randomUUID(), name, size, forwarded, path };
}

function resolvedPath(e: Entry): string {
  if (e.path === undefined) throw new Error('attachment path not resolved');
  return e.path;
}
