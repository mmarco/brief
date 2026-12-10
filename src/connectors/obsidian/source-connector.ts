/**
 * One Obsidian check of one vault (add-obsidian-source D95, D99, D102): walk,
 * compare with the stored file list, read only what differs, match moves, and
 * yield bounded pages of notes. Read-only: it only lists, stats and reads
 * through ObsidianFs, and imports nothing from `db` or `main`.
 *
 * What only the database can do stays with the driver
 * (src/main/obsidianSourceDriver.ts): committing each note's file-list row
 * with the note (`pendingFiles`, read by the driver's repository), the removal
 * and exclusion revisions of stored notes (`outcome`), and link resolution.
 *
 * Item faults (make-source-imports-resilient 15.5, D6): a note that the disk does not let Brief read, or that is larger
 * than Brief reads, is a set-aside `file`, and a folder that the disk does not list is a set-aside `folder`. A held note
 * stays as it is. The retry unit is the path: a set-aside path is read again only when it is due (at most 20 for each
 * check). A note that went between the walk and the read is not set aside: the next check sees what is there. A vault
 * root that is gone, refused or replaced stays a failure of the source, also when a note read finds it so.
 */
import { randomUUID } from 'node:crypto';
import type { Connector, ConnectorInitOptions } from '../types';
import { ItemFaultTally, readEach } from '../shared/itemGuard';
import type { Pacer } from '../../shared/node/browser-session/pacing';
import { SourceItemError, type SetAsideItem, type SetAsideKind } from '../../source/itemErrors';
import {
  SourceContractError,
  type JsonValue,
  type SourceContext,
  type SourceEnvelope,
  type SourceMutation,
} from '../../source/contract';
import { obsidianNameKey, obsidianNoteKey } from '../../shared/web/obsidianMarkdown';
import { fsErrorCode, nodeObsidianFs, type ObsidianFs } from './fs';
import { isNotePath, walkVault, type WalkEntry } from './walk';
import { compareWalk, sameStat, type StoredFile } from './compare';
import { hashFile, readNote, type NoteRead } from './read';
import { mapObsidianNote, type ObsidianPayload } from './source-mapper';

export const OBSIDIAN_STREAM = 'obsidian-source-v1';
/** A page's notes and text: small enough to commit quickly, never splitting a note. */
export const OBSIDIAN_PAGE_NOTES = 20;
export const OBSIDIAN_PAGE_BYTES = 8 * 1024 * 1024;
/** The due set-aside paths that 1 check reads again, as `SET_ASIDE_RETRY_LIMIT` (make-source-imports-resilient D6). */
const SET_ASIDE_RETRIES = 20;
/** The disk is local: no pace between reads. */
const NO_PACE: Pacer = { beforeRequest: async () => {}, throttled: () => {}, succeeded: () => {} };

/** One row of the stored file list, as a check writes it (obsidian_files). */
export interface FileRow {
  path: string;
  kind: 'note' | 'file';
  nameKey: string;
  inode: string;
  size: number;
  mtimeNs: string;
  ctimeNs: string;
  sha256: string | null;
  state: StoredFile['state'];
  excluded: boolean;
  /** The note it maps to (kind note). */
  nativeKey: string | null;
}

/** A note's row, committed with the note; `replaces` is its path before a move. */
export interface PendingNoteFile extends FileRow {
  replaces: string | null;
}

export interface ObsidianCheckOutcome {
  /** The generator ran to its end: every new or changed note was offered. */
  finished: boolean;
  /** Every folder was listed and no note was skipped mid-save: absence is evidence. */
  complete: boolean;
  /** A folder listing was refused. */
  blocked: boolean;
  /** Non-excluded notes the walk saw. */
  notesSeen: number;
  /** Rows written outside a note's commit: other files, excluded notes, content-equal re-reads. */
  fileRows: FileRow[];
  /** Paths whose rows go now: other files gone, and notes already removed or excluded whose file went. */
  goneFiles: string[];
  /**
   * Stored live notes the walk did not find and no move matched (D98). Their
   * rows go only with their removal revision, and only after a complete check.
   */
  missingNotes: Array<{ nativeKey: string; path: string }>;
  /** Stored live notes whose path Obsidian's Excluded files now names (D102). */
  excludedNotes: string[];
  /** Name keys whose notes or files appeared, went or moved: links to re-resolve (D97). */
  changedNames: Set<string>;
}

export interface ObsidianSourceOptions {
  root: string;
  binding: { device: string; inode: string };
  accountId: string;
  accountKey: string;
  context: SourceContext;
  generation: number;
  operationId: string;
  sequence: number;
  /** The stored file list, by path. */
  stored: ReadonlyMap<string, StoredFile>;
  /** Removed notes by their last path: a file there again restores the note. */
  removedByPath: ReadonlyMap<string, string>;
  /** Obsidian's Excluded files, as a path test (D102). */
  excluded: (path: string) => boolean;
  signal: AbortSignal;
  fs?: ObsidianFs;
  mintKey?: () => string;
  timeZone?: string;
  /**
   * After every note was offered, before the terminal page: stored payloads
   * the driver republishes, marked removed or excluded (D98, D102). The
   * connector cannot read them; the driver reads the database.
   */
  finalPayloads?: (outcome: Readonly<ObsidianCheckOutcome>) => ObsidianPayload[];
  /** The due set-aside paths, at most `limit` (`setAsidePorts`). */
  dueSetAside?(limit: number): ReadonlyArray<SetAsideItem & { tries: number }>;
  /** The set-aside paths of 1 kind, due or not (`setAsideKeys`). */
  setAsideKeys?(kind: SetAsideKind): ReadonlySet<string>;
}

interface Planned {
  entry: WalkEntry;
  nativeKey: string;
  replaces: string | null;
  stored: StoredFile | null;
}

/** Access to the vault root, classified; thrown before anything is read. */
export function assertVaultRoot(root: string, binding: { device: string; inode: string }, fs: ObsidianFs): void {
  let stat;
  try {
    stat = fs.lstatSync(root, { bigint: true });
  } catch (error) {
    throw vaultAccessError(error);
  }
  if (!stat.isDirectory()) throw new SourceContractError('obsidian-vault-unavailable');
  if (String(stat.dev) !== binding.device || String(stat.ino) !== binding.inode)
    throw new SourceContractError('obsidian-vault-replaced');
}

/** A vault root that cannot be read, as the access error a check stops on. */
function vaultAccessError(error: unknown): SourceContractError {
  const code = fsErrorCode(error);
  return new SourceContractError(
    code === 'EPERM' || code === 'EACCES' ? 'obsidian-permission-needed' : 'obsidian-vault-unavailable',
  );
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const nameKeyOf = (path: string): string =>
  isNotePath(path) ? obsidianNoteKey(nameOf(path)) : obsidianNameKey(nameOf(path));

export class ObsidianSourceConnector implements Connector<SourceEnvelope> {
  readonly id = 'obsidian';
  readonly source = 'obsidian' as const;
  readonly defaultContext = 'personal' as const;
  /** The file-list rows of the notes in the page being committed, by native key. */
  readonly pendingFiles = new Map<string, PendingNoteFile>();
  readonly outcome: ObsidianCheckOutcome = {
    finished: false,
    complete: false,
    blocked: false,
    notesSeen: 0,
    fileRows: [],
    goneFiles: [],
    missingNotes: [],
    excludedNotes: [],
    changedNames: new Set(),
  };
  private readonly fs: ObsidianFs;
  constructor(private readonly o: ObsidianSourceOptions) {
    this.fs = o.fs ?? nodeObsidianFs;
  }

  async initialize(_opts: ConnectorInitOptions): Promise<void> {
    assertVaultRoot(this.o.root, this.o.binding, this.fs);
  }
  async *watch(): AsyncIterable<SourceEnvelope> {
    throw new Error('Obsidian has no watch: every check walks (D95)');
  }

  async *backfill(): AsyncIterable<SourceEnvelope> {
    const o = this.o,
      fs = this.fs,
      out = this.outcome;
    o.signal.throwIfAborted();
    assertVaultRoot(o.root, o.binding, fs);
    // Set-aside paths: a due one is read again, another one waits for its turn (D6).
    const due = o.dueSetAside?.(SET_ASIDE_RETRIES) ?? [];
    const dueOf = (kind: SetAsideKind) => new Set(due.filter((d) => d.kind === kind).map((d) => d.key));
    const dueFiles = dueOf('file');
    const dueFolders = dueOf('folder');
    const heldFiles = o.setAsideKeys?.('file') ?? new Set<string>();
    const heldFolders = o.setAsideKeys?.('folder') ?? new Set<string>();
    const setAside: SetAsideItem[] = [];
    const restored: Array<{ kind: SetAsideKind; key: string }> = [];
    // macOS may allow the root's stat and refuse its listing.
    let walk;
    /** The set-aside folders that this check does not list: their wait has not ended. */
    const skippedFolders = new Set<string>();
    try {
      walk = walkVault(o.root, fs, {
        skipFolder: (path) => {
          const skip = heldFolders.has(path) && !dueFolders.has(path);
          if (skip) skippedFolders.add(path);
          return skip;
        },
      });
    } catch (error) {
      throw vaultAccessError(error);
    }
    // The vault root itself may have changed while it was walked.
    assertVaultRoot(o.root, o.binding, fs);
    out.blocked = walk.blocked;
    // A folder that the disk did not list is set aside; a due one that is listed now, or gone, leaves the list.
    for (const failed of walk.failedFolders)
      setAside.push({ kind: 'folder', key: failed.path, code: 'obsidian-folder-unreadable' });
    const failedFolders = new Set(walk.failedFolders.map((f) => f.path));
    for (const path of dueFolders)
      if (walk.listedFolders.has(path) || (walk.complete && !failedFolders.has(path)))
        restored.push({ kind: 'folder', key: path });
    const compared = compareWalk(walk.entries, o.stored);
    let skipped = 0;
    const row = (e: WalkEntry, over: Partial<FileRow>): FileRow => ({
      path: e.path,
      kind: isNotePath(e.path) ? 'note' : 'file',
      nameKey: nameKeyOf(e.path),
      inode: e.inode,
      size: e.size,
      mtimeNs: e.mtimeNs,
      ctimeNs: e.ctimeNs,
      sha256: null,
      state: 'ok',
      excluded: false,
      nativeKey: null,
      ...over,
    });

    // Files that are not notes: listed, never read (D104 displays them from the vault).
    const isNote = (e: { path: string }): boolean => isNotePath(e.path);
    for (const e of compared.added.filter((x) => !isNote(x))) {
      out.fileRows.push(row(e, { excluded: o.excluded(e.path) }));
      out.changedNames.add(nameKeyOf(e.path));
    }
    for (const { entry: e, stored } of [...compared.changed, ...compared.unchanged].filter((x) => !isNote(x.entry))) {
      const excluded = o.excluded(e.path);
      if (!sameStat(e, stored) || excluded !== stored.excluded) out.fileRows.push(row(e, { excluded }));
      if (excluded !== stored.excluded) out.changedNames.add(nameKeyOf(e.path));
    }
    // A folder that could not be listed is no evidence its files went.
    if (walk.complete)
      for (const gone of compared.missing.filter((x) => !isNote(x))) {
        out.goneFiles.push(gone.path);
        out.changedNames.add(nameKeyOf(gone.path));
      }

    // Notes. An excluded path is listed but never read; a stored live note there leaves (D102).
    const toRead: Planned[] = [];
    const added: WalkEntry[] = [];
    for (const e of compared.added.filter(isNote)) {
      if (o.excluded(e.path)) {
        out.fileRows.push(row(e, { excluded: true }));
        continue;
      }
      out.notesSeen++;
      added.push(e);
      // A new, moved or restored note can be what another note's link names.
      out.changedNames.add(nameKeyOf(e.path));
    }
    for (const { entry: e, stored } of [...compared.changed, ...compared.unchanged].filter((x) => isNote(x.entry))) {
      if (o.excluded(e.path)) {
        if (!stored.excluded) {
          out.fileRows.push(
            row(e, { excluded: true, sha256: stored.sha256, state: stored.state, nativeKey: stored.nativeKey }),
          );
          if (stored.nativeKey) {
            out.excludedNotes.push(stored.nativeKey);
            out.changedNames.add(nameKeyOf(e.path));
          }
        }
        continue;
      }
      out.notesSeen++;
      const retry =
        stored.excluded ||
        stored.nativeKey === null ||
        stored.state === 'unreadable' ||
        (stored.state === 'not-downloaded' && !e.dataless);
      if (!sameStat(e, stored) || retry) {
        if (stored.excluded || stored.nativeKey === null) out.changedNames.add(nameKeyOf(e.path));
        toRead.push({ entry: e, nativeKey: stored.nativeKey ?? (o.mintKey ?? mintNoteKey)(), replaces: null, stored });
      }
    }

    // Moves (D99): same inode first, then a note restored at its own path,
    // then one unique content match. Anything else is a new note. A note under a folder that this check did not list
    // (it failed, or it waits as set aside) is not missing: it never takes part in a match (review S10).
    const unlisted = [...failedFolders, ...skippedFolders];
    const underUnlisted = (path: string): boolean => unlisted.some((folder) => path.startsWith(`${folder}/`));
    const missingNotes = compared.missing.filter(
      (m) => isNote(m) && m.nativeKey !== null && !m.excluded && !underUnlisted(m.path),
    );
    const byInode = new Map<string, StoredFile>();
    for (const m of missingNotes) byInode.set(m.inode, m);
    const matched = new Set<string>();
    const unmatched: WalkEntry[] = [];
    for (const e of added) {
      const same = byInode.get(e.inode);
      if (same && !matched.has(same.path)) {
        matched.add(same.path);
        toRead.push({ entry: e, nativeKey: same.nativeKey!, replaces: same.path, stored: same });
        continue;
      }
      const restored = o.removedByPath.get(e.path);
      if (restored) {
        toRead.push({ entry: e, nativeKey: restored, replaces: null, stored: null });
        continue;
      }
      unmatched.push(e);
    }
    const leftMissing = missingNotes.filter((m) => !matched.has(m.path) && m.sha256 !== null);
    const contentMatch = new Map<WalkEntry, StoredFile>();
    if (leftMissing.length && unmatched.length) {
      const sizes = new Set(leftMissing.map((m) => m.size));
      const hashes = new Map<string, WalkEntry[]>();
      for (const e of unmatched) {
        if (!sizes.has(e.size) || e.dataless) continue;
        o.signal.throwIfAborted();
        const sha = hashFile(o.root, e, fs);
        if (sha) hashes.set(sha, [...(hashes.get(sha) ?? []), e]);
      }
      const missingBySha = new Map<string, StoredFile[]>();
      for (const m of leftMissing) missingBySha.set(m.sha256!, [...(missingBySha.get(m.sha256!) ?? []), m]);
      for (const [sha, entries] of hashes) {
        const candidates = missingBySha.get(sha) ?? [];
        // Only a one-to-one match is a move: two identical notes stay apart.
        if (candidates.length === 1 && entries.length === 1) {
          contentMatch.set(entries[0]!, candidates[0]!);
          matched.add(candidates[0]!.path);
        }
      }
    }
    for (const e of unmatched) {
      const m = contentMatch.get(e);
      toRead.push(
        m
          ? { entry: e, nativeKey: m.nativeKey!, replaces: m.path, stored: m }
          : { entry: e, nativeKey: (o.mintKey ?? mintNoteKey)(), replaces: null, stored: null },
      );
      out.changedNames.add(nameKeyOf(e.path));
    }
    // A note that moved away or went leaves its old name; links to it re-resolve after its removal commits.
    for (const m of missingNotes) out.changedNames.add(nameKeyOf(m.path));
    const unmatchedMissing = missingNotes.filter((m) => !matched.has(m.path));
    // Rows of notes already removed, or excluded, whose file is gone.
    if (walk.complete)
      for (const m of compared.missing.filter((x) => isNote(x) && (x.nativeKey === null || x.excluded)))
        out.goneFiles.push(m.path);

    // Read and publish, page by page. The set-aside and restored paths travel with the next envelope.
    let sequence = o.sequence;
    const parts = () => {
      const taken = {
        ...(setAside.length ? { setAside: setAside.splice(0) } : {}),
        ...(restored.length ? { restored: restored.splice(0) } : {}),
      };
      return taken;
    };
    const envelope = (mutations: SourceMutation[], terminal: boolean): SourceEnvelope => ({
      contractVersion: 1,
      source: 'obsidian',
      accountId: o.accountId,
      streamId: OBSIDIAN_STREAM,
      ingestionOperationId: o.operationId,
      generation: o.generation,
      batchId: randomUUID(),
      sequence: ++sequence,
      checkpoint: { version: 1, phase: terminal ? 'done' : 'walk' } as JsonValue,
      type: 'batch',
      terminal,
      mutations,
      ...parts(),
    });
    let page: SourceMutation[] = [];
    let bytes = 0;
    const flush = function* (this: ObsidianSourceConnector): Generator<SourceEnvelope> {
      if (!page.length) return;
      const e = envelope(page, false);
      page = [];
      bytes = 0;
      yield e;
      this.pendingFiles.clear();
    }.bind(this);
    const tally = new ItemFaultTally();
    /**
     * 1 note, read through the item guard. A read that the disk refuses, or a note that is too large, is the note's
     * fault, unless the vault root itself is gone or refused: that ends the check as before.
     */
    const readOne = async (plan: Planned): Promise<NoteRead> => {
      const read = readNote(o.root, plan.entry, fs);
      if (read.state === 'unreadable') {
        assertVaultRoot(o.root, o.binding, fs);
        throw new SourceItemError('obsidian-file-unreadable', 'file', plan.entry.path);
      }
      if (read.state === 'over-limit') throw new SourceItemError('obsidian-file-too-large', 'file', plan.entry.path);
      return read;
    };
    for (const plan of toRead) {
      o.signal.throwIfAborted();
      const e = plan.entry;
      // A set-aside note waits for its turn; the walk saw it, so it is no evidence of anything.
      if (heldFiles.has(e.path) && !dueFiles.has(e.path)) continue;
      tally.read('file');
      const guarded = await readEach([plan], readOne, { tally, pacer: NO_PACE, signal: o.signal });
      const read = guarded.results[0]?.value;
      if (!read) {
        setAside.push(...guarded.setAside);
        continue;
      }
      if (heldFiles.has(e.path)) restored.push({ kind: 'file', key: e.path });
      if (read.state === 'changed') {
        skipped++;
        continue;
      }
      const sha = read.state === 'ok' ? read.sha256 : null;
      const state: StoredFile['state'] = read.state === 'ok' ? 'ok' : read.state;
      // Same bytes, same place: only the file row moves on, never a revision (D95).
      if (
        plan.stored &&
        plan.replaces === null &&
        !plan.stored.excluded &&
        plan.stored.state === 'ok' &&
        sha !== null &&
        sha === plan.stored.sha256
      ) {
        out.fileRows.push(row(e, { sha256: sha, nativeKey: plan.nativeKey }));
        continue;
      }
      const payload: ObsidianPayload = mapObsidianNote({
        accountKey: o.accountKey,
        nativeKey: plan.nativeKey,
        context: o.context,
        path: e.path,
        mtimeMs: e.mtimeMs,
        birthtimeMs: e.birthtimeMs,
        sha256: sha,
        read:
          read.state === 'ok'
            ? { state: 'ok', text: read.text }
            : { state: read.state === 'not-downloaded' ? 'not-downloaded' : 'failed' },
        ...(o.timeZone ? { timeZone: o.timeZone } : {}),
      });
      const size = Buffer.byteLength(payload.body);
      if (page.length && (page.length >= OBSIDIAN_PAGE_NOTES || bytes + size > OBSIDIAN_PAGE_BYTES)) yield* flush();
      page.push({ type: 'upsert', payload });
      bytes += size;
      this.pendingFiles.set(plan.nativeKey, {
        ...row(e, { sha256: sha, state, nativeKey: plan.nativeKey }),
        replaces: plan.replaces,
      });
    }
    yield* flush();
    // A due path that the complete walk no longer finds is gone: it leaves the list, and the deletion rule of the vault
    // decides about its note.
    if (walk.complete) {
      const walked = new Set(walk.entries.map((x) => x.path));
      for (const path of dueFiles) if (!walked.has(path)) restored.push({ kind: 'file', key: path });
    }
    out.complete = walk.complete && skipped === 0;
    out.missingNotes = unmatchedMissing.map((m) => ({ nativeKey: m.nativeKey!, path: m.path }));
    out.finished = true;
    for (const payload of o.finalPayloads?.(out) ?? []) {
      if (page.length >= OBSIDIAN_PAGE_NOTES) yield* flush();
      page.push({ type: 'upsert', payload });
    }
    yield* flush();
    yield envelope([], true);
  }
}

export function mintNoteKey(): string {
  return `note:${randomUUID()}`;
}
