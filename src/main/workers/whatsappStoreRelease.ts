import { stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import type { Db } from '../../db/index.js';
import {
  whatsappAcceptedStoreOwner,
  whatsappReleaseProof,
  whatsappReleaseStoreRow,
  recordWhatsappReleaseProof,
} from '../../db/whatsapp/whatsappStoreReleaseProofs.js';
import { disposeStore } from '../sources/whatsapp/storeDisposal.js';
import type { WhatsappExecutionContext } from './whatsappSendWorker.js';
import { mirrorWhatsappOperationReceipts } from './whatsappSendWorker.js';

export interface WhatsappStoreReleaseInput {
  storesRoot: string;
  storeDir: string;
  binaryPath: string;
  unlink: boolean;
  retention: 'keep' | 'delete';
  context?: WhatsappExecutionContext;
  fixtureEnv?: Record<string, string>;
}

/** The same disposal driver is used by the backfill port and owned in-process tests. */
export async function releaseWhatsappStore(
  db: Db,
  input: WhatsappStoreReleaseInput,
  ports: {
    dispose?: (beforeRemove?: () => Promise<void>) => Promise<boolean>;
    mirror?: (context: WhatsappExecutionContext) => Promise<unknown>;
  } = {},
): Promise<{ confirmed: boolean }> {
  const storeId = basename(input.storeDir);
  if (resolve(input.storeDir) !== resolve(join(input.storesRoot, storeId)) || !storeId || storeId === '.')
    throw new Error('whatsapp-store-release-path');
  const store = whatsappReleaseStoreRow(db, storeId);
  if (!store) throw new Error('whatsapp-store-release-owner');
  const { context } = input;
  if (context) {
    if (
      context.storeBinding !== store.store_epoch ||
      resolve(context.storeDir) !== resolve(input.storeDir) ||
      context.binaryPath !== input.binaryPath ||
      (store.account_id !== null && store.account_id !== context.accountId)
    )
      throw new Error('whatsapp-store-release-context');
    if (!Number.isSafeInteger(context.accountGeneration) || context.accountGeneration < 0)
      throw new Error('whatsapp-store-release-generation');
  }
  const acceptedOwner = whatsappAcceptedStoreOwner(db, store.store_epoch);
  const accepted = !!acceptedOwner;
  if (accepted && !context) throw new Error('whatsapp-store-release-context');
  if (context && accepted) {
    if (acceptedOwner?.accountId !== context.accountId) throw new Error('whatsapp-store-release-owner');
  }
  const proof = whatsappReleaseProof(db, storeId);
  if (proof) {
    if (
      proof.store_epoch !== store.store_epoch ||
      proof.account_id !== (context?.accountId ?? store.account_id) ||
      proof.account_generation !== (context?.accountGeneration ?? null) ||
      proof.retention !== input.retention
    )
      throw new Error('whatsapp-store-release-proof-mismatch');
    try {
      await stat(input.storeDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      // A lost reply cannot prove whether logout succeeded, even if preservation did.
      return { confirmed: false };
    }
    const confirmed = await (ports.dispose
      ? ports.dispose()
      : disposeStore(
          {
            binaryPath: input.binaryPath,
            storesRoot: input.storesRoot,
            ...(input.fixtureEnv ? { fixtureEnv: input.fixtureEnv } : {}),
          },
          input.storeDir,
          input.unlink,
        ));
    return { confirmed };
  }
  try {
    await stat(input.storeDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('whatsapp-store-release-unproven');
    throw error;
  }
  const beforeRemove = async (): Promise<void> => {
    if (input.retention === 'keep' && context)
      await (ports.mirror ?? ((selected) => mirrorWhatsappOperationReceipts(db, selected)))(context);
    recordWhatsappReleaseProof(db, {
      storeId,
      storeEpoch: store.store_epoch,
      accountId: context?.accountId ?? store.account_id,
      accountGeneration: context?.accountGeneration ?? null,
      retention: input.retention,
      mirroredAt: Date.now(),
    });
  };
  const confirmed = await (ports.dispose
    ? ports.dispose(beforeRemove)
    : disposeStore(
        {
          binaryPath: input.binaryPath,
          storesRoot: input.storesRoot,
          ...(input.fixtureEnv ? { fixtureEnv: input.fixtureEnv } : {}),
        },
        input.storeDir,
        input.unlink,
        beforeRemove,
      ));
  return { confirmed };
}
