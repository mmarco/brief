import { rename } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
/** Caller owns path and identity authorization. A refused rename keeps the previous destination intact. */
export async function replaceOwnedFile(
  staged: string,
  destination: string,
  options: { attempts?: number; delayMs?: number } = {},
): Promise<void> {
  const { attempts = 12, delayMs = 25 } = options;
  if (
    !Number.isInteger(attempts) ||
    attempts < 1 ||
    attempts > 32 ||
    !Number.isInteger(delayMs) ||
    delayMs < 0 ||
    delayMs > 1000
  )
    throw new Error('invalid-file-retry-policy');
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      await rename(staged, destination);
      return;
    } catch (error) {
      if (
        process.platform !== 'win32' ||
        !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '') ||
        attempt === attempts - 1
      )
        throw error;
      await setTimeout(delayMs);
    }
  }
}
