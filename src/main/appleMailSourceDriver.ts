/**
 * The Apple Mail driver (add-browser-session-sources task 10.2): the Apple Account's iCloud Mail web app in the
 * signed-in browser, through the acquisition seam `IcloudMailReads`.
 */
import { ownAppleMailAddresses, ownWorkAddresses } from '../db/contacts/ownAddresses';
import type { Db } from '../db';
import { getSourceConnection, enabledSourceAccountIdsWithKey } from '../db/source/sourceAccounts';
import { sourceCheckpoint } from '../db/source/sourceSync';
import { setAsideKeys, setAsidePorts } from '../db/source/sourceSetAside';
import { appleMailRepository } from '../db/apple/appleMail';
import {
  activateIcloudMailAccount,
  completeAppleMailCutover,
  mailControlGeneration,
  recordAppleMailRunFailure,
  recordIcloudMailFrom,
} from '../db/apple/appleMailAccounts';
import { requireSource, type SourceEnvelope } from '../source/contract';
import { readSourceRecords } from '../db/source/sourceRecords';
import type { RunBackfillResult } from './workers/backfill-protocol.js';
import { budgetAndBarriers, runMailStep, runSourceStream } from '../index/sourceStream';
import type { IcloudMailReads } from '../connectors/apple-mail/source-client';
import { ICLOUD_MAIL_STREAM, IcloudMailSourceConnector } from '../connectors/apple-mail/browser/connector';
import { downloadIcloudMailFiles } from './storage/appleMailFileStore';

export interface AppleMailRunOptions {
  maxCommittedPages?: number;
  /** The acquisition seam (add-browser-session-sources D14, task 10.1): the iCloud Mail web app (task 10.2). */
  client: IcloudMailReads;
  step?: 'metadata' | 'files';
  maxFileJobs?: number;
  activate: boolean;
  controlGeneration: number;
  days: number;
  workDomains: readonly string[];
  filesRoot: string;
  signal: AbortSignal;
  now?: () => number;
  beforeAccept?: (e: SourceEnvelope) => Promise<void>;
  afterAccept?: (e: SourceEnvelope, committed: boolean) => Promise<void>;
}

/** The store key of an Apple Account's iCloud Mail messages. */
export const icloudMailStoreKey = (address: string): string => `icloud:${address}`;

/**
 * The iCloud Mail run (task 10.2): the Apple Account's 1 account, keyed by its address. `activate` enables it and sets
 * the window's lower bound; otherwise it runs only while enabled. The walk, then (unless `step` is `metadata`) the file
 * pass. A lost session or a changed web app ends the run with its own error (D7).
 */
export function runAppleMailSource(db: Db, o: AppleMailRunOptions): Promise<RunBackfillResult> {
  const client = o.client;
  return runMailStep(db, 'apple-mail-store', o.step, 'mail-import-already-running', async () => {
    const start = Date.now();
    const now = (): number => o.now?.() ?? Date.now();
    o.signal.throwIfAborted();
    requireSource(mailControlGeneration(db) === o.controlGeneration, 'stale-mail-control');
    const address = await client.account();
    let account: { id: string; generation: number } | null = null;
    if (o.activate) account = activateIcloudMailAccount(db, address, now() - o.days * 86_400_000);
    else {
      const id = enabledSourceAccountIdsWithKey(db, ['apple-mail'], address)[0];
      if (id) account = { id, generation: getSourceConnection(db, id).generation };
    }
    if (!account)
      return {
        batchesProcessed: 0,
        contentSeen: 0,
        contactsSeen: 0,
        durationMs: Date.now() - start,
        accountOutcomes: [],
      };
    const { id, generation } = account;
    // The From address, for compose and for the own addresses of Contacts. A failed preference read does not stop the
    // import; the address stays as last recorded.
    if (client.sendFrom)
      try {
        recordIcloudMailFrom(db, id, address, await client.sendFrom());
      } catch (error) {
        if (o.signal.aborted) throw error;
      }
    const files = () => downloadIcloudMailFiles(db, o.filesRoot, id, generation, client, o.signal, o.maxFileJobs);
    if (o.step === 'files') {
      await files();
      return {
        batchesProcessed: 0,
        contentSeen: 0,
        contactsSeen: 0,
        durationMs: Date.now() - start,
        accountOutcomes: [{ accountId: id, generation, state: 'yielded' }],
        yielded: true,
      };
    }
    // The items that earlier runs set aside, which the connector reads again first (make-source-imports-resilient D6).
    const setAside = setAsidePorts(db, id, now);
    let walk;
    try {
      walk = await runSourceStream({
        db,
        account: { id, generation },
        stream: ICLOUD_MAIL_STREAM,
        repositories: { 'apple-mail': appleMailRepository },
        limits: { records: 2000, bytes: 32 * 1024 * 1024 },
        staleCode: 'stale-mail-control',
        signal: o.signal,
        ...budgetAndBarriers(o),
        consumesBudget: (_envelope, index) => index > 1,
        connector: (operationId) =>
          new IcloudMailSourceConnector({
            client,
            accountId: id,
            accountKey: address,
            generation,
            operationId,
            epoch: icloudMailStoreKey(address),
            days: o.days,
            workDomains: o.workDomains,
            ownAddresses: ownWorkAddresses(db),
            personalAddresses: ownAppleMailAddresses(db),
            signal: o.signal,
            ...(o.now ? { now: o.now } : {}),
            ports: {
              progress: () => ({
                checkpoint: sourceCheckpoint(db, id, ICLOUD_MAIL_STREAM),
                sequence: getSourceConnection(db, id).last_sequence,
              }),
              heldFlags: (keys) => {
                const held = new Map<string, number>();
                for (const record of readSourceRecords(db, id, [...keys]).values()) {
                  if (record.state !== 'live') continue;
                  const stored = appleMailRepository.readStored(db, record);
                  if (stored?.payload.source === 'apple-mail') held.set(record.native_key, stored.payload.flags);
                }
                return held;
              },
              stored: (key) => {
                const record = readSourceRecords(db, id, [key]).get(key);
                const stored = record?.state === 'live' ? appleMailRepository.readStored(db, record) : undefined;
                return stored?.payload.source === 'apple-mail' ? stored.payload : undefined;
              },
              dueSetAside: setAside.dueSetAside,
              setAsideKeys: (kind) => setAsideKeys(db, id, kind),
            },
          }),
        ...(o.now ? { now: o.now } : {}),
      });
    } catch (error) {
      // The phase stays as it was: the row reads the failure from the sync status (make-source-imports-resilient D10).
      if (!o.signal.aborted)
        recordAppleMailRunFailure(db, id, (error as { code?: string }).code ?? 'mail-import-failed');
      throw error;
    }
    if (walk.yielded)
      return {
        batchesProcessed: walk.batchesProcessed,
        contentSeen: walk.seen,
        contactsSeen: 0,
        durationMs: Date.now() - start,
        accountOutcomes: [{ accountId: id, generation, state: 'yielded' }],
        yielded: true,
      };
    completeAppleMailCutover(db, id, now());
    if (o.step !== 'metadata') await files();
    return {
      batchesProcessed: walk.batchesProcessed,
      contentSeen: walk.seen,
      contactsSeen: 0,
      durationMs: Date.now() - start,
      accountOutcomes: [{ accountId: id, generation, state: 'completed', checkedAt: now() }],
    };
  });
}
