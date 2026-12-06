import { replaceOwnedFile } from '../../shared/node/fileReplace';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { link, mkdir, readFile, readdir, rm, rmdir, writeFile } from 'node:fs/promises';

interface OwnerRecord {
  bootId: string | null;
  ownerPid: number;
  childPid: number | null;
  intent: boolean;
  claimId?: string;
  closed?: boolean;
}

export class WhatsappOwnershipPendingError extends Error {
  constructor(readonly reason: 'unconfirmed-launch' | 'unconfirmed-owner' | 'store-retiring') {
    super(`whatsapp-ownership-pending:${reason}`);
  }
}

const bootIdentity = (): string | null => {
  try {
    return readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  } catch {
    /* macOS */
  }
  try {
    return execFileSync('/usr/sbin/sysctl', ['-n', 'kern.boottime'], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
};
const processAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
};
const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 50));
const exists = async (path: string): Promise<boolean> => {
  try {
    await readFile(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EISDIR') return true;
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
};
const record = async (path: string): Promise<OwnerRecord | null | undefined> => {
  try {
    const value: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (!value || typeof value !== 'object') return null;
    const row = value as Partial<OwnerRecord>;
    return typeof row.ownerPid === 'number' &&
      typeof row.intent === 'boolean' &&
      (row.childPid === null || typeof row.childPid === 'number') &&
      (row.bootId === null || typeof row.bootId === 'string') &&
      (row.claimId === undefined || typeof row.claimId === 'string') &&
      (row.closed === undefined || typeof row.closed === 'boolean') &&
      (row.closed !== true || typeof row.claimId === 'string')
      ? (row as OwnerRecord)
      : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    return null;
  }
};
const writeRecord = async (path: string, value: OwnerRecord): Promise<void> => {
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
  await replaceOwnedFile(temp, path);
};
const removeEmpty = async (path: string): Promise<void> => {
  try {
    await rmdir(path);
  } catch (error) {
    if (!['ENOENT', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  }
};

export interface WhatsappOwnershipOptions {
  bootId?: string | null;
  ownerPid?: number;
  isAlive?: (pid: number) => boolean;
  wait?: () => Promise<void>;
  /** Deterministic test seam for the filesystem claim-publication boundary. */
  beforeClaimWrite?: () => Promise<void>;
  /** Deterministic test seam for a child binding admitted before settlement. */
  beforeChildBindWrite?: () => Promise<void>;
}

export function createWhatsappStoreOwnership(options: WhatsappOwnershipOptions = {}) {
  const bootId = options.bootId === undefined ? bootIdentity() : options.bootId;
  const ownerPid = options.ownerPid ?? process.pid;
  const isAlive = options.isAlive ?? processAlive;
  const wait = options.wait ?? pause;
  const paths = (storeDir: string) => ({
    lock: `${storeDir}.brief-owner`,
    children: `${storeDir}.brief-children`,
    retiring: `${storeDir}.brief-retiring`,
    recovery: `${storeDir}.brief-recovery`,
  });
  const departed = (row: OwnerRecord): boolean =>
    (bootId !== null && row.bootId !== null && bootId !== row.bootId) || !isAlive(row.ownerPid);
  const childSettled = (row: OwnerRecord): boolean => {
    if (bootId !== null && row.bootId !== null && bootId !== row.bootId) return true;
    if (!row.intent) return true;
    if (row.childPid === null) throw new WhatsappOwnershipPendingError('unconfirmed-launch');
    return !isAlive(row.childPid);
  };
  const inspect = async (file: string): Promise<boolean> => {
    const row = await record(file);
    if (row === undefined) return true;
    if (!row) throw new WhatsappOwnershipPendingError('unconfirmed-owner');
    // This marker is written only after the returned child has closed. It
    // remains useful if a live owner loses its in-memory lease during cleanup.
    if (row.closed) return true;
    if (!departed(row)) return false;
    return childSettled(row);
  };
  const inspectChildren = async (storeDir: string): Promise<boolean> => {
    const { children } = paths(storeDir);
    let names: string[];
    try {
      names = await readdir(children);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
      throw error;
    }
    let quiet = true;
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const file = `${children}/${name}`;
      if (await inspect(file)) await rm(file, { force: true });
      else quiet = false;
    }
    if (quiet) await removeEmpty(children);
    return quiet;
  };
  const waitRecovery = async (recovery: string): Promise<void> => {
    const owner = await record(recovery);
    if (owner === undefined) return;
    if (!owner || departed(owner)) throw new WhatsappOwnershipPendingError('unconfirmed-owner');
    await wait();
  };
  /** Every exclusive claim, stale cleanup and exclusive settlement holds this atomically published gate. */
  const withRecoveryGate = async <T>(storeDir: string, work: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
    const { recovery } = paths(storeDir);
    for (let attempt = 0; attempt < 100; attempt++) {
      signal?.throwIfAborted();
      const temp = `${recovery}.${randomUUID()}.tmp`;
      let claimed = false;
      try {
        await writeFile(temp, JSON.stringify({ bootId, ownerPid, childPid: null, intent: false }), {
          flag: 'wx',
          mode: 0o600,
        });
        await link(temp, recovery);
        claimed = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      } finally {
        await rm(temp, { force: true });
      }
      if (!claimed) {
        await waitRecovery(recovery);
        continue;
      }
      try {
        return await work();
      } finally {
        await rm(recovery, { force: true });
      }
    }
    throw new WhatsappOwnershipPendingError('unconfirmed-owner');
  };
  const clearStaleLock = async (storeDir: string): Promise<boolean> =>
    withRecoveryGate(storeDir, async () => {
      const { lock } = paths(storeDir);
      if (!(await exists(lock))) return true;
      const owner = `${lock}/owner.json`;
      if (!(await exists(owner))) throw new WhatsappOwnershipPendingError('unconfirmed-owner');
      if (!(await inspect(owner))) return false;
      await rm(lock, { recursive: true, force: true });
      return true;
    });
  const quiesce = async (storeDir: string): Promise<void> => {
    const { lock, recovery } = paths(storeDir);
    for (;;) {
      let quiet = await inspectChildren(storeDir);
      if (await exists(lock)) quiet = (await clearStaleLock(storeDir)) && quiet;
      if (await exists(recovery)) {
        await waitRecovery(recovery);
        quiet = false;
      }
      if (quiet) return;
      await wait();
    }
  };
  const acquireInternal = async (
    storeDir: string,
    mode: 'exclusive' | 'passive',
    signal: AbortSignal,
    retiringOwner: boolean,
  ) => {
    const { lock, children, retiring } = paths(storeDir);
    const checkRetirement = async (): Promise<void> => {
      if ((await exists(retiring)) !== retiringOwner) throw new WhatsappOwnershipPendingError('store-retiring');
    };
    await checkRetirement();
    let file: string;
    const owner: OwnerRecord = {
      bootId,
      ownerPid,
      childPid: null,
      intent: false,
      claimId: randomUUID(),
      closed: false,
    };
    if (mode === 'exclusive') {
      file = `${lock}/owner.json`;
      for (;;) {
        signal.throwIfAborted();
        await checkRetirement();
        const outcome = await withRecoveryGate(
          storeDir,
          async (): Promise<'acquired' | 'retry' | 'wait'> => {
            await checkRetirement();
            try {
              await mkdir(lock);
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
              if (!(await exists(file))) throw new WhatsappOwnershipPendingError('unconfirmed-owner');
              if (!(await inspect(file))) return 'wait';
              await rm(lock, { recursive: true, force: true });
              return 'retry';
            }
            try {
              await options.beforeClaimWrite?.();
              await writeRecord(file, owner);
              await checkRetirement();
              return 'acquired';
            } catch (error) {
              await rm(lock, { recursive: true, force: true });
              throw error;
            }
          },
          signal,
        );
        if (outcome === 'acquired') break;
        if (outcome === 'wait') await wait();
      }
    } else {
      await mkdir(children, { recursive: true });
      file = `${children}/${randomUUID()}.json`;
      try {
        await writeRecord(file, owner);
        await checkRetirement();
      } catch (error) {
        await rm(file, { force: true });
        await removeEmpty(children);
        throw error;
      }
    }
    let settled = false;
    let closing = false;
    let settlement: Promise<void> | undefined;
    let updates = Promise.resolve();
    const updateOwner = (write: () => Promise<void>): Promise<void> => {
      const next = updates.then(write);
      updates = next.catch(() => undefined);
      return next;
    };
    return {
      recordLaunchIntent: async (): Promise<void> => {
        if (closing) throw new Error('whatsapp-owner-settled');
        await updateOwner(async () => {
          owner.intent = true;
          await writeRecord(file, owner);
        });
      },
      bindChild: async (pid: number | undefined): Promise<void> => {
        if (closing) throw new Error('whatsapp-owner-settled');
        await updateOwner(async () => {
          await options.beforeChildBindWrite?.();
          if (!owner.intent) {
            owner.intent = true;
            await writeRecord(file, owner);
          }
          if (pid !== undefined) {
            owner.childPid = pid;
            await writeRecord(file, owner);
          }
        });
      },
      settle: (): Promise<void> => {
        if (settled) return Promise.resolve();
        if (settlement) return settlement;
        closing = true;
        settlement = (async () => {
          await updates;
          const current = await record(file);
          if (current === null) throw new WhatsappOwnershipPendingError('unconfirmed-owner');
          if (current && current.claimId === owner.claimId && !current.closed)
            await writeRecord(file, { ...owner, closed: true });
          if (mode === 'exclusive')
            await withRecoveryGate(storeDir, async () => {
              const held = await record(file);
              if (held === null) throw new WhatsappOwnershipPendingError('unconfirmed-owner');
              // Another claimant may already have reclaimed our closed lease.
              if (held?.claimId === owner.claimId) await rm(lock, { recursive: true, force: true });
            });
          else {
            await rm(file, { force: true });
            await removeEmpty(children);
          }
          settled = true;
        })().finally(() => {
          settlement = undefined;
        });
        return settlement;
      },
    };
  };
  const acquire = (storeDir: string, mode: 'exclusive' | 'passive', signal: AbortSignal) =>
    acquireInternal(storeDir, mode, signal, false);
  const retire = async (storeDir: string): Promise<void> => {
    const { retiring } = paths(storeDir);
    try {
      await writeFile(retiring, '', { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    await quiesce(storeDir);
  };
  return {
    acquire,
    /** Only the disposal driver receives this adapter after retire and receipt preservation. */
    acquireRetiringLogout: (storeDir: string, signal: AbortSignal) =>
      acquireInternal(storeDir, 'exclusive', signal, true),
    quiesce,
    retire,
  };
}

export const whatsappStoreOwnership = createWhatsappStoreOwnership();
