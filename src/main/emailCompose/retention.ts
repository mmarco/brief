import { createHash } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Db } from '../../db';
import { deleteEmailAccountWorkBatch, requireEmailAccountDeletion } from '../../db/email-compose/retention';
import { writeWithoutHolding } from '../../db/writeRetry';

export function createEmailComposeCleanup(deps: {
  db(): Db;
  filesRoot: string;
  quiesceAccount(accountId: string): Promise<void>;
}) {
  return {
    async deleteAccount(accountId: string): Promise<void> {
      requireEmailAccountDeletion(deps.db(), accountId);
      await deps.quiesceAccount(accountId);
      requireEmailAccountDeletion(deps.db(), accountId);
      // This is the account's exclusive private preparation tree, never a source copy or selected original.
      const folder = createHash('sha256').update(accountId).digest('hex');
      await rm(join(deps.filesRoot, folder), { recursive: true, force: true });
      while (await writeWithoutHolding(deps.db(), () => deleteEmailAccountWorkBatch(deps.db(), accountId)))
        await new Promise<void>((resolve) => setImmediate(resolve));
    },
  };
}
