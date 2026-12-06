/**
 * How a source's own acquisition expresses deletion (retain-deleted-source-records,
 * design Decision 2). The shared contract only transports the evidence; each
 * source's acquisition decides what qualifies before it sends it:
 *
 * - an explicit `delete` mutation (Gmail history or verified not-found, Apple
 *   Mail and Apple Notes native deletion, Google Contacts provider deletion,
 *   Outlook's exact Microsoft verification, Drive) and an authoritative
 *   complete snapshot that no longer holds a record (Apple Contacts);
 * - a mark carried inside an upsert: WhatsApp's helper tombstone (sender for
 *   everyone, or the user for themselves) and Obsidian's note missing after an
 *   authorized complete walk.
 *
 * A mark is a lifecycle transition, never new content: ingestion retains the
 * content acquired before it and never versions the marked payload. An
 * Obsidian note excluded in Obsidian is withheld, not deleted, and is never
 * labelled Deleted at source. Calendar cancellations, Gmail trash and Outlook
 * folder moves are ordinary content changes. Pure: no I/O.
 */
import type { SourceKind, SourcePayload } from './contract';

/** The reason recorded for an explicit `delete` mutation from a source's acquisition. */
export const SOURCE_DELETION_REASON = 'source-deleted';
/** The reason recorded for an `access-lost` mutation (Google Drive, complete-uat-ws05-search-drive D4). */
export const SOURCE_ACCESS_LOST_REASON = 'drive-access-lost';
/** The reason recorded for a record an authoritative complete snapshot no longer holds. */
export const SNAPSHOT_ABSENCE_REASON = 'absent-from-complete-snapshot';
/** The reason recorded for an Obsidian note an authorized complete walk no longer found. */
export const OBSIDIAN_MISSING_REASON = 'missing-from-vault';

export type SourceLifecycleMark =
  | {
      kind: 'deleted';
      reason: string;
      /** The provider's deletion time, when the source reports one. */
      sourceDeletedAt: number | null;
      /** When the source's acquisition observed it, when it says so. */
      observedAt: number | null;
    }
  | { kind: 'withheld' };

/** The lifecycle mark a payload carries, or null for ordinary content. */
export function sourceLifecycleMark(p: SourcePayload): SourceLifecycleMark | null {
  if (p.source === 'whatsapp' && p.deleted)
    return { kind: 'deleted', reason: p.deleted.reason, sourceDeletedAt: p.deleted.at, observedAt: null };
  if (p.source === 'obsidian' && p.removedReason === 'missing')
    return { kind: 'deleted', reason: OBSIDIAN_MISSING_REASON, sourceDeletedAt: null, observedAt: p.removedAt };
  if (p.source === 'obsidian' && p.removedReason === 'excluded') return { kind: 'withheld' };
  return null;
}

/**
 * Sources whose deletion is final: a later delivery of the same message is a
 * stale history page, never restoration (WhatsApp, D89). Every other source
 * restores a record when its own acquisition delivers it again.
 */
const FINAL_DELETION: ReadonlySet<SourceKind> = new Set<SourceKind>(['whatsapp']);
export const sourceDeletionIsFinal = (source: SourceKind): boolean => FINAL_DELETION.has(source);

/**
 * The acquired content a stored payload still holds, as an unmarked payload:
 * the payload itself when it carries no mark, the note without its removal
 * mark for Obsidian (a removed note keeps its text), and null for a WhatsApp
 * tombstone (the helper's tombstone carries no content to retain).
 */
export function retainableContent(p: SourcePayload): SourcePayload | null {
  if (p.source === 'whatsapp') return p.deleted ? null : p;
  if (p.source === 'obsidian') return p.removedReason === null ? p : { ...p, removedAt: null, removedReason: null };
  return p;
}

/** The alias under which a Delete from Brief also suppresses an Obsidian note: its vault path (hashed, never stored). */
export function vaultPathAlias(path: string): string {
  return `vault-path:${path}`;
}
/**
 * Identities a Delete from Brief suppresses besides the native key, as alias keys (hashed with the source and the
 * canonical account key by `sourceIdentityDigest`; never stored as text). An Obsidian note's native key is minted
 * when a walk first meets the file, and the purge removes the stored file list row that carried it, so a later walk
 * would mint a new key: the vault path names the note again instead.
 */
export function suppressionAliases(p: SourcePayload): string[] {
  return p.source === 'obsidian' ? [vaultPathAlias(p.path)] : [];
}
