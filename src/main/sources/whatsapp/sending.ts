import type { Db } from '../../../db/index';
import type { WhatsappStoreRow } from '../../../db/whatsapp/whatsappAccounts';
import { whatsappRecoveryHighWater } from '../../../db/whatsapp/whatsappSendExecution';
import type { WhatsappExecutionContext } from '../../workers/whatsappSendWorker';

interface WhatsappSendingDeps {
  db(): Db | undefined;
  /** Return only enabled, linked account IDs. This is a launch snapshot. */
  accounts(): string[];
  activeContext(accountId: string): WhatsappExecutionContext | null;
  /** Private old-store binding; it may be disabled and never grants dispatch authority. */
  preservationContext(
    accountId: string,
    generation: number,
    oldStore?: WhatsappStoreRow,
  ): WhatsappExecutionContext | null;
  mirror(context: WhatsappExecutionContext): Promise<unknown>;
  recoverAccount(
    context: WhatsappExecutionContext,
    input: {
      cutoff: number;
      highWater: number;
      batchLimit: 50;
      networkChecksPerAccount: 4;
    },
  ): Promise<unknown>;
  retire(storeDir: string): Promise<void>;
}

export function createWhatsappSending(deps: WhatsappSendingDeps) {
  const recoverWhatsappSending = async (input: {
    cutoff: number;
    batchLimit: 50;
    networkChecksPerAccount: 4;
  }): Promise<void> => {
    const db = deps.db();
    if (!db) return;
    const accounts = deps.accounts().map((accountId) => ({
      accountId,
      highWater: whatsappRecoveryHighWater(db, accountId),
      context: deps.activeContext(accountId),
    }));
    const settled = await Promise.allSettled(
      accounts.map(async (account) => {
        if (account.context) await deps.recoverAccount(account.context, { ...input, highWater: account.highWater });
      }),
    );
    const failures = settled.filter((result) => result.status === 'rejected').length;
    if (failures) console.warn('[whatsapp] recovery-account-failed', failures);
    // Local or provider uncertainty stays held for explicit Check or a later launch.
  };

  const prepareWhatsappStoreRelease = async (
    accountId: string,
    generation: number,
    retention: 'keep' | 'delete',
    oldStore?: WhatsappStoreRow,
  ): Promise<void> => {
    const context = deps.preservationContext(accountId, generation, oldStore);
    if (!context) return;
    // The persistent retiring marker closes admission before reading the last helper receipt.
    await deps.retire(context.storeDir);
    if (retention === 'keep') await deps.mirror(context);
  };

  return { recoverWhatsappSending, prepareWhatsappStoreRelease };
}
