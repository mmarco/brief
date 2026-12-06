import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { createWhatsappStoreOwnership } from './whatsappWorkOwnership';

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

/** The ownership marker is Brief-owned; negative child PIDs name detached process groups. */
export function createImessageSendOwnership(draftFileRoot: string) {
  const ownership = createWhatsappStoreOwnership({ isAlive: alive });
  const key = join(draftFileRoot, 'imessage-native-send');
  return {
    acquire: async (signal: AbortSignal) => {
      await mkdir(draftFileRoot, { recursive: true, mode: 0o700 });
      return ownership.acquire(key, 'exclusive', signal);
    },
    quiesce: () => ownership.quiesce(key),
    retire: () => ownership.retire(key),
  };
}

export async function reapImessageProcessGroup(pid: number): Promise<void> {
  if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error('imessage-send-invalid-child');
  const group = -pid;
  if (!alive(group)) return;
  try {
    process.kill(group, 'SIGTERM');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
  for (let i = 0; i < 40 && alive(group); i++) await new Promise((r) => setTimeout(r, 50));
  if (!alive(group)) return;
  try {
    process.kill(group, 'SIGKILL');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
  for (let i = 0; i < 40 && alive(group); i++) await new Promise((r) => setTimeout(r, 50));
  if (alive(group)) throw new Error('imessage-send-child-pending');
}
