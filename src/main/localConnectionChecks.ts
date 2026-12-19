import { access, lstat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { obsidianVault, obsidianAccountState } from '../db/obsidian/obsidian';
import type { Db } from '../db/index';
import { sourceSyncBase } from '../db/source/sourceSyncStatus';
import { getSourceConnection } from '../db/source/sourceAccounts';
import type { ConnectionEvidence } from '../shared/web/sourceSyncStatus';

export async function checkLocalAccess(
  path: string | null | undefined,
  vault: boolean,
): Promise<ConnectionEvidence['access']> {
  if (!path) return 'unavailable';
  try {
    const target = vault ? join(path, '.obsidian') : path;
    if (vault && !(await lstat(target)).isDirectory()) return 'unavailable';
    await access(target, constants.R_OK | (vault ? constants.X_OK : 0));
    return 'available';
  } catch (error) {
    return ['EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '') ? 'denied' : 'unavailable';
  }
}

/** The shortest time between two automatic checks of a local account whose last check failed. */
export const LOCAL_RETRY_MS = 30_000;

export function localConnectionChecks(
  db: () => Db | undefined,
  changed: () => void,
  messagesPath?: () => string | null,
  now: () => number = Date.now,
) {
  const results = new Map<string, ConnectionEvidence>();
  const checkedAt = new Map<string, number>();
  const pending = new Map<string, Promise<void>>();
  /**
   * `missingOnly` is the reconcile after a status change. It starts a check for an account that has no result, and it
   * checks a failed result again after `LOCAL_RETRY_MS`: a browser account retries by itself, and a local one must
   * also, or 1 failed check shows "Needs attention" until the user checks again. The failed result stays shown until
   * the new one is known, and an equal result is not announced, so a reconcile that `changed` causes cannot loop.
   */
  function run(only?: string, missingOnly = false) {
    const open = db();
    if (!open) return [];
    return sourceSyncBase(open, Date.now(), only).flatMap((row) => {
      if (!row.enabled || (row.source !== 'imessage' && row.source !== 'obsidian')) return [];
      const id = row.accountId;
      const connection = getSourceConnection(open, id);
      if (connection.phase !== 'idle') return [];
      const generation = String(connection.generation);
      const last = results.get(id);
      const again = missingOnly && last?.generation === generation;
      if (again && (last.phase === 'verified' || last.phase === 'checking')) return [];
      if (again && now() - (checkedAt.get(id) ?? 0) < LOCAL_RETRY_MS) return [];
      const key = id + ':' + generation;
      const current = pending.get(key);
      if (current) return [current];
      const vault = row.source === 'obsidian';
      const path = vault ? obsidianVault(open, id)?.path : messagesPath?.();
      const base = { groupId: id, generation, retryAt: null };
      if (!again) results.set(id, { ...base, phase: 'checking', access: 'pending', verifiedAt: null });
      const work = checkLocalAccess(path, vault)
        .then((access) => {
          const shown = results.get(id);
          if (db() !== open || shown?.generation !== generation) return;
          if (vault && obsidianAccountState(open, id)?.access_state === 'replaced') access = 'unavailable';
          const phase = access === 'available' ? 'verified' : access === 'denied' ? 'permission-denied' : 'unavailable';
          checkedAt.set(id, now());
          results.set(id, { ...base, phase, access, verifiedAt: access === 'available' ? now() : null });
          if (phase !== 'verified') console.warn(`[connections] local check of ${row.source}: ${access}`);
          if (!again || shown.phase !== phase || shown.access !== access) changed();
        })
        .finally(() => pending.delete(key));
      pending.set(key, work);
      return [work];
    });
  }
  return {
    run,
    get: (id: string) => results.get(id),
    clear: () => {
      results.clear();
      checkedAt.clear();
    },
  };
}
