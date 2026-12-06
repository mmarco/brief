import type { Db } from '../../db/index';
import { writeWithoutHolding } from '../../db/writeRetry';
import { requireEmailAccount } from '../../db/email-compose/drafts';
import { repairEmailAttemptBatch } from '../../db/email-compose/recovery';

export interface RecoveryDeps {
  db(): Db;
  accountIds: readonly string[];
  now(): number;
  checkOutcome(attemptId: string): Promise<unknown>;
  signal?: AbortSignal;
  onBatch?(size: number): void;
}
export async function recoverEmailCompose(deps: RecoveryDeps): Promise<void> {
  for (const accountId of new Set(deps.accountIds)) {
    let cursor = '',
      checks = 0;
    while (!deps.signal?.aborted) {
      const page = await writeWithoutHolding(deps.db(), () =>
        repairEmailAttemptBatch(deps.db(), accountId, cursor, deps.now()),
      );
      if (!page.attempts.length) break;
      deps.onBatch?.(page.attempts.length);
      for (const attempt of page.attempts) {
        if (deps.signal?.aborted) return;
        if (checks >= 4 || !['accepted', 'unknown'].includes(attempt.state)) continue;
        try {
          requireEmailAccount(deps.db(), attempt.snapshot.binding);
        } catch {
          continue;
        }
        checks++;
        try {
          await deps.checkOutcome(attempt.id);
        } catch {
          /* Retain uncertainty for explicit Check again. */
        }
      }
      if (page.attempts.length < 50 || !page.cursor) break;
      cursor = page.cursor;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }
}
