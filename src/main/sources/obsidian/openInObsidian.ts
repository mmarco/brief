/**
 * "Open in Obsidian" (add-obsidian-source D103): main builds the request from
 * the stored note, never from the renderer, and asks macOS to open it. The
 * general external-URL allowlist (src/main/externalUrls.ts) is unchanged, so
 * no note body or model output can drive Obsidian.
 */
import { join } from 'node:path';
import type { Db } from '../../../db/index.js';
import { getSourceConnection } from '../../../db/source/sourceAccounts.js';
import { getSourceRecord } from '../../../db/source/sourceRecords.js';
import {
  obsidianAccountState,
  obsidianFileInode,
  obsidianNotePath,
  obsidianVault,
} from '../../../db/obsidian/obsidian.js';
import { nodeObsidianFs, type ObsidianFs } from '../../../connectors/obsidian/fs.js';
import { assertVaultRoot } from '../../../connectors/obsidian/source-connector.js';

/** `obsidian://open?path=…`: Obsidian finds the vault that holds the file, so vault names never collide. */
export function obsidianOpenUri(absolutePath: string): string {
  return `obsidian://open?path=${encodeURIComponent(absolutePath)}`;
}

export type OpenInObsidianRefusal =
  'not-a-note' | 'removed' | 'moved' | 'vault-unavailable' | 'not-installed' | 'open-failed';
export const OPEN_REFUSAL_MESSAGE: Record<OpenInObsidianRefusal, string> = {
  'not-a-note': 'Only an Obsidian note can open in Obsidian.',
  removed: 'This note is no longer in the vault, so Obsidian cannot open it.',
  moved: 'This note moved in the vault since Brief last checked it. Try again in a minute.',
  'vault-unavailable': 'The vault is not available to Brief right now, so the note cannot be opened.',
  'not-installed': "Obsidian isn't installed on this Mac.",
  'open-failed': 'macOS could not open the note in Obsidian.',
};

export interface OpenInObsidianDeps {
  openExternal(uri: string): Promise<void>;
  /** Whether an app on this Mac handles `obsidian://` links. */
  appAvailable(): boolean;
  fs?: ObsidianFs;
}

/** Recheck the record and its vault now, then open the note; nothing in the vault changes. */
export async function openInObsidian(
  db: Db,
  recordId: string,
  deps: OpenInObsidianDeps,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const refuse = (why: OpenInObsidianRefusal) => ({ ok: false as const, error: OPEN_REFUSAL_MESSAGE[why] });
  const record = getSourceRecord(db, recordId);
  if (!record || record.kind !== 'obsidian' || record.state !== 'live') return refuse('not-a-note');
  const note = obsidianNotePath(db, recordId);
  if (!note) return refuse('not-a-note');
  if (note.removed_at !== null) return refuse('removed');
  const vault = obsidianVault(db, record.account_id);
  const state = obsidianAccountState(db, record.account_id);
  if (
    !vault ||
    getSourceConnection(db, record.account_id).phase === 'deleting' ||
    (state && state.access_state !== 'connected')
  )
    return refuse('vault-unavailable');
  const fs = deps.fs ?? nodeObsidianFs;
  const path = join(vault.path, note.path);
  try {
    assertVaultRoot(vault.path, { device: vault.device, inode: vault.inode }, fs);
    const file = fs.lstatSync(path, { bigint: true });
    if (!file.isFile()) return refuse('removed');
    // Another file may have taken the note's path since the last check.
    const inode = obsidianFileInode(db, record.account_id, note.path);
    if (inode !== String(file.ino)) return refuse('moved');
  } catch {
    return refuse('vault-unavailable');
  }
  if (!deps.appAvailable()) return refuse('not-installed');
  try {
    await deps.openExternal(obsidianOpenUri(path));
    return { ok: true };
  } catch {
    return refuse('open-failed');
  }
}
